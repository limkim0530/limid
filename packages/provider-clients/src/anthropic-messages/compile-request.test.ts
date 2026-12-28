import type { GenerationPreferences } from '@limid/contracts'
import type { ChatMessage } from '@limid/core'
import { unknownModelCapabilities, type ModelCapabilitiesV1 } from '@limid/model-capabilities'
import { describe, expect, it } from 'vitest'
import { normalizeBaseUrl } from '../shared/normalize-base-url'
import { ANTHROPIC_UNKNOWN_MODEL_MAX_TOKENS, compileAnthropicMessagesRequest } from './compile-request'
import { ANTHROPIC_CUSTOM_DIALECT, ANTHROPIC_STANDARD_DIALECT, ANTHROPIC_VERSION } from './dialects'
import { profile } from '../test-utils/profile'

const messages: ChatMessage[] = [
    { role: 'system', content: 'You are a translator.' },
    { role: 'user', content: 'Translate: hello' },
]

const caps = (modelId: string): ModelCapabilitiesV1 => profile('anthropic-messages', modelId)
const opus5 = caps('claude-opus-5')
const fable = caps('claude-fable-5-1')
const sonnet46 = caps('claude-sonnet-4-6')
const haiku45 = caps('claude-haiku-4-5')
const unknown = unknownModelCapabilities('anthropic-messages')
const providerDefault: GenerationPreferences = { reasoning: { mode: 'provider-default' } }

function compile(model: string, capabilities: ModelCapabilitiesV1, preferences: GenerationPreferences) {
    return compileAnthropicMessagesRequest({ model, messages, preferences, capabilities })
}

describe('anthropic dialects', () => {
    it('standard: x-api-key + anthropic-version, /v1/messages appended once', () => {
        expect(ANTHROPIC_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://api.anthropic.com').url).toString()).toBe('https://api.anthropic.com/v1/messages')
        expect(ANTHROPIC_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://api.anthropic.com/v1/').url).toString()).toBe('https://api.anthropic.com/v1/messages')
        expect(ANTHROPIC_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://gateway.example/anthropic').url).toString()).toBe('https://gateway.example/anthropic/v1/messages')
        expect(ANTHROPIC_STANDARD_DIALECT.headers('sk-1')).toEqual({ 'x-api-key': 'sk-1', 'anthropic-version': ANTHROPIC_VERSION })
        expect(ANTHROPIC_STANDARD_DIALECT.defaultBaseUrl).toBe('https://api.anthropic.com')
    })

    it('custom: omits x-api-key when the key is empty but always pins the version', () => {
        expect(ANTHROPIC_CUSTOM_DIALECT.headers('')).toEqual({ 'anthropic-version': ANTHROPIC_VERSION })
        expect(ANTHROPIC_CUSTOM_DIALECT.endpoint(normalizeBaseUrl('http://localhost:4000/v1').url).toString()).toBe('http://localhost:4000/v1/messages')
    })
})

describe('compileAnthropicMessagesRequest — golden fixtures', () => {
    it('base request: system on top, user message, max_tokens from the catalog, stream', () => {
        const compiled = compile('claude-opus-5', opus5, providerDefault)
        expect(compiled.body).toEqual({
            model: 'claude-opus-5',
            max_tokens: 128_000,
            stream: true,
            system: 'You are a translator.',
            messages: [{ role: 'user', content: 'Translate: hello' }],
        })
        expect(compiled.warnings).toEqual([])
        expect(compiled.effectivePreferences).toEqual(providerDefault)
    })

    it('puts a picture before the text of its message', () => {
        const compiled = compileAnthropicMessagesRequest({ model: 'claude-opus-5', capabilities: opus5, preferences: providerDefault,
            messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'Read', image: { mimeType: 'image/jpeg', data: 'AAAA' } }] })
        expect(compiled.body).toMatchObject({
            system: 'S',
            messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } }, { type: 'text', text: 'Read' }] }],
        })
    })

    it('adaptive effort -> thinking.adaptive + output_config.effort', () => {
        for (const value of ['low', 'medium', 'high', 'xhigh', 'max']) {
            const compiled = compile('claude-opus-5', opus5, { reasoning: { mode: 'effort', value } })
            expect(compiled.body).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: value } })
            expect(compiled.warnings).toEqual([])
        }
    })

    it('disabled -> thinking.disabled on models that can disable; reset with a warning on Fable', () => {
        const opus = compile('claude-opus-5', opus5, { reasoning: { mode: 'disabled' } })
        expect(opus.body).toMatchObject({ thinking: { type: 'disabled' } })
        expect(opus.body).not.toHaveProperty('output_config')

        const fab = compile('claude-fable-5-1', fable, { reasoning: { mode: 'disabled' } })
        expect(fab.body).not.toHaveProperty('thinking')
        expect(fab.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
        expect(fab.effectivePreferences.reasoning).toEqual({ mode: 'provider-default' })

        // These answer `disabled` with a 400.
        for (const model of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5-6']) {
            const compiled = compile(model, caps(model), { reasoning: { mode: 'disabled' } })
            expect(compiled.body, model).not.toHaveProperty('thinking')
            expect(compiled.warnings, model).toEqual([expect.objectContaining({ reason: 'reasoning-cannot-disable' })])
        }
    })

    it('provider-default sends no thinking field at all', () => {
        for (const [model, capabilities] of [['claude-opus-5', opus5], ['claude-haiku-4-5', haiku45], ['claude-fable-5-1', fable]] as const) {
            expect(compile(model, capabilities, providerDefault).body).not.toHaveProperty('thinking')
        }
    })

    it('xhigh is rejected on 4.6 and falls back with a warning', () => {
        const compiled = compile('claude-sonnet-4-6', sonnet46, { reasoning: { mode: 'effort', value: 'xhigh' } })
        expect(compiled.body).not.toHaveProperty('thinking')
        expect(compiled.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('budget -> thinking.enabled with budget_tokens; must stay below max_tokens', () => {
        const compiled = compile('claude-haiku-4-5', haiku45, { reasoning: { mode: 'budget', tokens: 4_096 } })
        expect(compiled.body).toMatchObject({ max_tokens: 64_000, thinking: { type: 'enabled', budget_tokens: 4_096 } })
        expect(compiled.body).not.toHaveProperty('output_config')
        expect(() => compile('claude-haiku-4-5', haiku45, { reasoning: { mode: 'budget', tokens: 4_096 }, maxOutputTokens: 4_096 })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        expect(() => compile('claude-haiku-4-5', haiku45, { reasoning: { mode: 'budget', tokens: 100 } })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        expect(() => compile('claude-haiku-4-5', haiku45, { reasoning: { mode: 'budget', tokens: 40_000 } })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('disabled on the budget family simply omits thinking', () => {
        const compiled = compile('claude-haiku-4-5', haiku45, { reasoning: { mode: 'disabled' } })
        expect(compiled.body).not.toHaveProperty('thinking')
        expect(compiled.warnings).toEqual([])
        expect(compiled.effectivePreferences.reasoning).toEqual({ mode: 'disabled' })
    })

    it('never converts effort into budget or budget into effort', () => {
        const effortOnBudget = compile('claude-haiku-4-5', haiku45, { reasoning: { mode: 'effort', value: 'high' } })
        expect(effortOnBudget.body).not.toHaveProperty('thinking')
        expect(effortOnBudget.body).not.toHaveProperty('output_config')
        expect(effortOnBudget.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')

        const budgetOnEffort = compile('claude-opus-5', opus5, { reasoning: { mode: 'budget', tokens: 2_048 } })
        expect(budgetOnEffort.body).not.toHaveProperty('thinking')
        expect(budgetOnEffort.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('temperature: dropped on Opus 5, sent on 4.6 without thinking, dropped on 4.6 with thinking', () => {
        const dropped = compile('claude-opus-5', opus5, { ...providerDefault, temperature: 0.3 })
        expect(dropped.body).not.toHaveProperty('temperature')
        expect(dropped.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'temperature' })])

        const sent = compile('claude-sonnet-4-6', sonnet46, { ...providerDefault, temperature: 0.3 })
        expect(sent.body).toHaveProperty('temperature', 0.3)

        const conflict = compile('claude-sonnet-4-6', sonnet46, { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.3 })
        expect(conflict.body).not.toHaveProperty('temperature')
        expect(conflict.body).toMatchObject({ thinking: { type: 'adaptive' } })
        expect(conflict.warnings).toEqual([expect.objectContaining({ code: 'CONFLICTING_OPTION', field: 'temperature' })])

        expect(() => compile('claude-sonnet-4-6', sonnet46, { ...providerDefault, temperature: 1.5 })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('max_tokens: user value > catalog maximum > 8,192 for unknown models', () => {
        expect(compile('claude-opus-5', opus5, { ...providerDefault, maxOutputTokens: 2_048 }).body).toHaveProperty('max_tokens', 2_048)
        expect(compile('claude-opus-5', opus5, providerDefault).body).toHaveProperty('max_tokens', 128_000)
        const unknownBody = compile('claude-private', unknown, { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.2, maxOutputTokens: 512 })
        expect(unknownBody.body).toEqual({
            model: 'claude-private',
            max_tokens: ANTHROPIC_UNKNOWN_MODEL_MAX_TOKENS,
            stream: true,
            system: 'You are a translator.',
            messages: [{ role: 'user', content: 'Translate: hello' }],
        })
        expect(unknownBody.warnings.map((w) => w.field).sort()).toEqual(['maxOutputTokens', 'reasoning', 'temperature'])
        expect(() => compile('claude-opus-5', opus5, { ...providerDefault, maxOutputTokens: 1_000_000 })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('maps assistant turns and joins several system messages', () => {
        const compiled = compileAnthropicMessagesRequest({
            model: 'claude-opus-5', capabilities: opus5, preferences: providerDefault,
            messages: [{ role: 'system', content: 'A' }, { role: 'system', content: 'B' }, { role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'u2' }],
        })
        expect(compiled.body.system).toBe('A\n\nB')
        expect(compiled.body.messages).toEqual([{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'u2' }])
    })

    it('rejects an empty model, a foreign protocol profile and a prompt without user turns', () => {
        expect(() => compile(' ', opus5, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        const foreign = { ...opus5, protocol: 'openai-chat' } as ModelCapabilitiesV1
        expect(() => compile('claude-opus-5', foreign, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        expect(() => compileAnthropicMessagesRequest({ model: 'claude-opus-5', capabilities: opus5, preferences: providerDefault, messages: [{ role: 'system', content: 'only' }] })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('does not mutate the input preferences', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'ultra' }, temperature: 0.3 }
        const snapshot = structuredClone(prefs)
        compile('claude-opus-5', opus5, prefs)
        expect(prefs).toEqual(snapshot)
    })
})
