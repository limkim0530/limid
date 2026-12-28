import type { GenerationPreferences } from '@limid/contracts'
import type { ChatMessage } from '@limid/core'
import { unknownModelCapabilities, type ModelCapabilitiesV1 } from '@limid/model-capabilities'
import { describe, expect, it } from 'vitest'
import { normalizeBaseUrl } from '../shared/normalize-base-url'
import { compileGeminiRequest } from './compile-request'
import { GEMINI_CUSTOM_DIALECT, GEMINI_STANDARD_DIALECT } from './dialects'
import { profile } from '../test-utils/profile'

const messages: ChatMessage[] = [
    { role: 'system', content: 'You are a translator.' },
    { role: 'user', content: 'Translate: hello' },
]

const caps = (modelId: string): ModelCapabilitiesV1 => profile('gemini-generate-content', modelId)
const flash38 = caps('gemini-3.8-flash')
const flash35 = caps('gemini-3.5-flash')
const flash25 = caps('gemini-2.5-flash')
const pro25 = caps('gemini-2.5-pro')
const unknown = unknownModelCapabilities('gemini-generate-content')
const providerDefault: GenerationPreferences = { reasoning: { mode: 'provider-default' } }

function compile(model: string, capabilities: ModelCapabilitiesV1, preferences: GenerationPreferences) {
    return compileGeminiRequest({ model, messages, preferences, capabilities })
}

describe('gemini dialects', () => {
    it('standard: x-goog-api-key header, model in the path, alt=sse', () => {
        const base = normalizeBaseUrl('https://generativelanguage.googleapis.com').url
        expect(GEMINI_STANDARD_DIALECT.endpoint(base, 'gemini-3.8-flash').toString()).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse')
        expect(GEMINI_STANDARD_DIALECT.headers('AIza-1')).toEqual({ 'x-goog-api-key': 'AIza-1' })
        expect(GEMINI_STANDARD_DIALECT.defaultBaseUrl).toBe('https://generativelanguage.googleapis.com')
    })

    it('keeps an explicit version segment and never puts the key in the URL', () => {
        expect(GEMINI_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://generativelanguage.googleapis.com/v1beta/').url, 'gemini-2.5-flash').toString()).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
        expect(GEMINI_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://proxy.example/google/v1').url, 'gemini-2.5-flash').toString()).toBe('https://proxy.example/google/v1/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
        expect(GEMINI_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://proxy.example').url, 'gemini-2.5-flash').toString()).not.toContain('key=')
    })

    it('custom: omits the header when the key is empty', () => {
        expect(GEMINI_CUSTOM_DIALECT.headers('')).toEqual({})
    })
})

describe('compileGeminiRequest — golden fixtures', () => {
    it('base request: systemInstruction, user content, no generationConfig', () => {
        const compiled = compile('gemini-3.8-flash', flash38, providerDefault)
        expect(compiled.body).toEqual({
            systemInstruction: { parts: [{ text: 'You are a translator.' }] },
            contents: [{ role: 'user', parts: [{ text: 'Translate: hello' }] }],
        })
        expect(compiled.warnings).toEqual([])
        expect(compiled.effectivePreferences).toEqual(providerDefault)
    })

    it('thinking level goes into generationConfig.thinkingConfig.thinkingLevel', () => {
        for (const value of ['low', 'medium', 'high']) {
            const compiled = compile('gemini-3.8-flash', flash38, { reasoning: { mode: 'effort', value } })
            expect(compiled.body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: value } } })
            expect(compiled.warnings).toEqual([])
        }
        expect(compile('gemini-3.5-flash', flash35, { reasoning: { mode: 'effort', value: 'minimal' } }).body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'minimal' } } })
    })

    it('minimal is rejected on 3.8 Flash and disabled is reset on 3.x', () => {
        const minimal = compile('gemini-3.8-flash', flash38, { reasoning: { mode: 'effort', value: 'minimal' } })
        expect(minimal.body).not.toHaveProperty('generationConfig')
        expect(minimal.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')

        const disabled = compile('gemini-3.8-flash', flash38, { reasoning: { mode: 'disabled' } })
        expect(disabled.body).not.toHaveProperty('generationConfig')
        expect(disabled.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
        expect(disabled.effectivePreferences.reasoning).toEqual({ mode: 'provider-default' })
    })

    it('budget goes into thinkingBudget; disabled sends 0 only where allowed', () => {
        expect(compile('gemini-2.5-flash', flash25, { reasoning: { mode: 'budget', tokens: 2_048 } }).body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingBudget: 2_048 } } })
        expect(compile('gemini-2.5-flash', flash25, { reasoning: { mode: 'disabled' } }).body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })

        const proDisabled = compile('gemini-2.5-pro', pro25, { reasoning: { mode: 'disabled' } })
        expect(proDisabled.body).not.toHaveProperty('generationConfig')
        expect(proDisabled.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')

        expect(() => compile('gemini-2.5-pro', pro25, { reasoning: { mode: 'budget', tokens: 64 } })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        expect(() => compile('gemini-2.5-flash', flash25, { reasoning: { mode: 'budget', tokens: 100_000 } })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('never converts effort into budget or budget into effort', () => {
        const budgetOn3x = compile('gemini-3.8-flash', flash38, { reasoning: { mode: 'budget', tokens: 2_048 } })
        expect(budgetOn3x.body).not.toHaveProperty('generationConfig')
        expect(budgetOn3x.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')

        const effortOn25 = compile('gemini-2.5-flash', flash25, { reasoning: { mode: 'effort', value: 'high' } })
        expect(effortOn25.body).not.toHaveProperty('generationConfig')
        expect(effortOn25.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('temperature: dropped on 3.x, sent on 2.5, out of range refuses', () => {
        const dropped = compile('gemini-3.8-flash', flash38, { ...providerDefault, temperature: 0.4 })
        expect(dropped.body).not.toHaveProperty('generationConfig')
        expect(dropped.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'temperature' })])

        const sent = compile('gemini-2.5-flash', flash25, { reasoning: { mode: 'budget', tokens: 1_024 }, temperature: 0.4, maxOutputTokens: 2_048 })
        expect(sent.body).toMatchObject({ generationConfig: { temperature: 0.4, maxOutputTokens: 2_048, thinkingConfig: { thinkingBudget: 1_024 } } })
        expect(sent.warnings).toEqual([])

        expect(() => compile('gemini-2.5-flash', flash25, { ...providerDefault, temperature: 3 })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('unknown model keeps only systemInstruction and contents', () => {
        const compiled = compile('gemini-9-ultra', unknown, { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.1, maxOutputTokens: 512 })
        expect(compiled.body).toEqual({
            systemInstruction: { parts: [{ text: 'You are a translator.' }] },
            contents: [{ role: 'user', parts: [{ text: 'Translate: hello' }] }],
        })
        expect(compiled.warnings.map((w) => w.field).sort()).toEqual(['maxOutputTokens', 'reasoning', 'temperature'])
    })

    it('puts a picture before the text of its message', () => {
        const compiled = compileGeminiRequest({ model: 'gemini-3.8-flash', capabilities: flash38, preferences: providerDefault,
            messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'Read', image: { mimeType: 'image/jpeg', data: 'AAAA' } }] })
        expect(compiled.body).toEqual({
            systemInstruction: { parts: [{ text: 'S' }] },
            contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } }, { text: 'Read' }] }],
        })
    })

    it('maps assistant turns to the model role and joins system messages as separate parts', () => {
        const compiled = compileGeminiRequest({
            model: 'gemini-3.8-flash', capabilities: flash38, preferences: providerDefault,
            messages: [{ role: 'system', content: 'A' }, { role: 'system', content: 'B' }, { role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'u2' }],
        })
        expect(compiled.body).toEqual({
            systemInstruction: { parts: [{ text: 'A' }, { text: 'B' }] },
            contents: [
                { role: 'user', parts: [{ text: 'u' }] },
                { role: 'model', parts: [{ text: 'a' }] },
                { role: 'user', parts: [{ text: 'u2' }] },
            ],
        })
    })

    it('rejects an empty model, a foreign protocol profile and a prompt without user turns', () => {
        expect(() => compile(' ', flash38, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        const foreign = { ...flash38, protocol: 'openai-chat' } as ModelCapabilitiesV1
        expect(() => compile('gemini-3.8-flash', foreign, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        expect(() => compileGeminiRequest({ model: 'gemini-3.8-flash', capabilities: flash38, preferences: providerDefault, messages: [{ role: 'system', content: 'only' }] })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('does not mutate the input preferences', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'ultra' }, temperature: 0.3 }
        const snapshot = structuredClone(prefs)
        compile('gemini-3.8-flash', flash38, prefs)
        expect(prefs).toEqual(snapshot)
    })
})
