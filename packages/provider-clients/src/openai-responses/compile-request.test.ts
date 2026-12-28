import type { GenerationPreferences } from '@limid/contracts'
import type { ChatMessage } from '@limid/core'
import { unknownModelCapabilities, type ModelCapabilitiesV1 } from '@limid/model-capabilities'
import { describe, expect, it } from 'vitest'
import { normalizeBaseUrl } from '../shared/normalize-base-url'
import { compileOpenAIResponsesRequest } from './compile-request'
import { getOpenAIResponsesDialect, OPENAI_RESPONSES_AZURE_DIALECT, OPENAI_RESPONSES_CUSTOM_DIALECT, OPENAI_RESPONSES_STANDARD_DIALECT } from './dialects'
import { profile } from '../test-utils/profile'

const messages: ChatMessage[] = [
    { role: 'system', content: 'You are a translator.' },
    { role: 'user', content: 'Translate: hello' },
]

const caps = (modelId: string): ModelCapabilitiesV1 => profile('openai-responses', modelId)
const gpt51 = caps('gpt-5.1')
const o4mini = caps('o4-mini')
const gpt5 = caps('gpt-5')
const gpt4o = caps('gpt-4o-mini')
const unknown = unknownModelCapabilities('openai-responses')
const providerDefault: GenerationPreferences = { reasoning: { mode: 'provider-default' } }

function compile(model: string, capabilities: ModelCapabilitiesV1, preferences: GenerationPreferences) {
    return compileOpenAIResponsesRequest({ model, messages, preferences, capabilities })
}

describe('openai-responses dialects', () => {
    it('standard: Bearer auth, /responses appended to the pasted base, no /v1 inference', () => {
        expect(OPENAI_RESPONSES_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://api.openai.com/v1').url).toString()).toBe('https://api.openai.com/v1/responses')
        expect(OPENAI_RESPONSES_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://api.openai.com/v1/').url).toString()).toBe('https://api.openai.com/v1/responses')
        expect(OPENAI_RESPONSES_STANDARD_DIALECT.endpoint(normalizeBaseUrl('https://api.deepseek.com').url).toString()).toBe('https://api.deepseek.com/responses')
        expect(OPENAI_RESPONSES_STANDARD_DIALECT.headers('sk-1')).toEqual({ Authorization: 'Bearer sk-1' })
        expect(OPENAI_RESPONSES_STANDARD_DIALECT.defaultBaseUrl).toBe('https://api.openai.com/v1')
        expect(OPENAI_RESPONSES_STANDARD_DIALECT.label).toBe('OpenAI')
    })

    it('azure: api-key header on the v1 surface, deployment name is the model', () => {
        expect(OPENAI_RESPONSES_AZURE_DIALECT.endpoint(normalizeBaseUrl('https://my-res.openai.azure.com/openai/v1').url).toString()).toBe('https://my-res.openai.azure.com/openai/v1/responses')
        expect(OPENAI_RESPONSES_AZURE_DIALECT.headers('k')).toEqual({ 'api-key': 'k' })
        expect(OPENAI_RESPONSES_AZURE_DIALECT.defaultBaseUrl).toBe('')
    })

    it('custom: omits Authorization when the key is empty (local proxies); DashScope compatible mode keeps its path', () => {
        expect(OPENAI_RESPONSES_CUSTOM_DIALECT.headers('')).toEqual({})
        expect(OPENAI_RESPONSES_CUSTOM_DIALECT.headers('dash-key')).toEqual({ Authorization: 'Bearer dash-key' })
        expect(OPENAI_RESPONSES_CUSTOM_DIALECT.endpoint(normalizeBaseUrl('https://dashscope.aliyuncs.com/compatible-mode/v1').url).toString()).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/responses')
        expect(OPENAI_RESPONSES_CUSTOM_DIALECT.label).toBe('Responses-compatible endpoint')
    })

    it('resolves by id and never hands out a Bearer gateway variant', () => {
        expect(getOpenAIResponsesDialect('standard')).toBe(OPENAI_RESPONSES_STANDARD_DIALECT)
        expect(getOpenAIResponsesDialect('azure')).toBe(OPENAI_RESPONSES_AZURE_DIALECT)
        expect(getOpenAIResponsesDialect('custom')).toBe(OPENAI_RESPONSES_CUSTOM_DIALECT)
        expect(getOpenAIResponsesDialect('custom-bearer')).toBe(OPENAI_RESPONSES_STANDARD_DIALECT)
    })
})

describe('compileOpenAIResponsesRequest — golden fixtures', () => {
    it('base request: model, stream, store: false, instructions from system, input turns; nothing else', () => {
        const compiled = compile('gpt-4o-mini', gpt4o, providerDefault)
        expect(compiled.body).toEqual({
            model: 'gpt-4o-mini',
            stream: true,
            store: false,
            instructions: 'You are a translator.',
            input: [{ role: 'user', content: 'Translate: hello' }],
        })
        expect(compiled.warnings).toEqual([])
        expect(compiled.effectivePreferences).toEqual(providerDefault)
    })

    it('never emits the fields the slice forbids, whatever the preferences', () => {
        const cases: [string, ModelCapabilitiesV1, GenerationPreferences][] = [
            ['gpt-5.1', gpt51, { reasoning: { mode: 'effort', value: 'high' }, maxOutputTokens: 4096 }],
            ['gpt-4o-mini', gpt4o, { ...providerDefault, temperature: 0.4 }],
            ['private', unknown, { reasoning: { mode: 'budget', tokens: 2048 } }],
        ]
        for (const [model, capabilities, preferences] of cases) {
            const body = compile(model, capabilities, preferences).body
            for (const field of ['messages', 'text', 'tools', 'tool_choice', 'previous_response_id', 'conversation', 'include', 'truncation', 'metadata', 'user', 'service_tier', 'stream_options', 'reasoning_effort', 'max_tokens', 'max_completion_tokens']) {
                expect(body, `${model} ${field}`).not.toHaveProperty(field)
            }
            if (typeof body.reasoning === 'object' && body.reasoning !== null) {
                expect(body.reasoning).not.toHaveProperty('summary')
            }
            expect(body.store).toBe(false)
        }
    })

    it('effort -> reasoning.effort for every rung of the model ladder', () => {
        for (const value of ['none', 'low', 'medium', 'high']) {
            const compiled = compile('gpt-5.1', gpt51, { reasoning: { mode: 'effort', value } })
            expect(compiled.body).toMatchObject({ reasoning: { effort: value } })
            expect(compiled.body).not.toHaveProperty('reasoning_effort')
            expect(compiled.warnings).toEqual([])
            expect(compiled.effectivePreferences).toEqual({ reasoning: { mode: 'effort', value } })
        }
        for (const value of ['minimal', 'low', 'medium', 'high']) {
            expect(compile('gpt-5', gpt5, { reasoning: { mode: 'effort', value } }).body).toMatchObject({ reasoning: { effort: value } })
        }
    })

    it('an effort outside the ladder is dropped with a warning, never converted', () => {
        const compiled = compile('o4-mini', o4mini, { reasoning: { mode: 'effort', value: 'xhigh' } })
        expect(compiled.body).not.toHaveProperty('reasoning')
        expect(compiled.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
        expect(compiled.effectivePreferences.reasoning).toEqual({ mode: 'provider-default' })
    })

    it('disabled -> reasoning.effort none only when the ladder lists none; otherwise reset with a warning', () => {
        const can = compile('gpt-5.1', gpt51, { reasoning: { mode: 'disabled' } })
        expect(can.body).toMatchObject({ reasoning: { effort: 'none' } })
        expect(can.warnings).toEqual([])
        expect(can.effectivePreferences.reasoning).toEqual({ mode: 'disabled' })

        const cannot = compile('o4-mini', o4mini, { reasoning: { mode: 'disabled' } })
        expect(cannot.body).not.toHaveProperty('reasoning')
        expect(cannot.warnings[0]).toMatchObject({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })
        expect(cannot.effectivePreferences.reasoning).toEqual({ mode: 'provider-default' })
    })

    it('provider-default sends no reasoning field at all', () => {
        for (const [model, capabilities] of [['gpt-5.1', gpt51], ['o4-mini', o4mini], ['gpt-4o-mini', gpt4o]] as const) {
            expect(compile(model, capabilities, providerDefault).body).not.toHaveProperty('reasoning')
        }
    })

    it('a `none` model never receives reasoning fields; budget and toggle selections are dropped, never converted', () => {
        const effort = compile('gpt-4o-mini', gpt4o, { reasoning: { mode: 'effort', value: 'high' } })
        expect(effort.body).not.toHaveProperty('reasoning')
        expect(effort.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
        const budget = compile('gpt-5.1', gpt51, { reasoning: { mode: 'budget', tokens: 2048 } })
        expect(budget.body).not.toHaveProperty('reasoning')
        expect(budget.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
        const enabled = compile('gpt-5.1', gpt51, { reasoning: { mode: 'enabled' } })
        expect(enabled.body).not.toHaveProperty('reasoning')
        expect(enabled.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('an always-on toggle model with the `none` style sends nothing extra for enabled', () => {
        const alwaysOn: ModelCapabilitiesV1 = { ...unknown, modelPattern: 'always-on', reasoning: { kind: 'toggle', canDisable: false } }
        const compiled = compile('always-on', alwaysOn, { reasoning: { mode: 'enabled' }, temperature: 0.5 })
        expect(Object.keys(compiled.body).sort()).toEqual(['input', 'instructions', 'model', 'store', 'stream'])
        expect(compiled.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'temperature' })])
        expect(compiled.effectivePreferences).toEqual({ reasoning: { mode: 'enabled' } })
    })

    it('temperature and max_output_tokens only when supported and set; out-of-range refuses to compile', () => {
        const plain = compile('gpt-4o-mini', gpt4o, { ...providerDefault, temperature: 0.2, maxOutputTokens: 2048 })
        expect(plain.body).toMatchObject({ temperature: 0.2, max_output_tokens: 2048 })
        expect(plain.warnings).toEqual([])

        const reasoningModel = compile('gpt-5.1', gpt51, { reasoning: { mode: 'effort', value: 'low' }, temperature: 0.3, maxOutputTokens: 1024 })
        expect(reasoningModel.body).not.toHaveProperty('temperature')
        expect(reasoningModel.body).toMatchObject({ reasoning: { effort: 'low' }, max_output_tokens: 1024 })
        expect(reasoningModel.warnings).toEqual([expect.objectContaining({ code: 'CONFLICTING_OPTION', field: 'temperature' })])
        // gpt-5.1 with reasoning off accepts a temperature.
        expect(compile('gpt-5.1', gpt51, { reasoning: { mode: 'disabled' }, temperature: 0.3 }).body).toMatchObject({ temperature: 0.3, reasoning: { effort: 'none' } })

        // Without a user setting there is no max_output_tokens at all (unlike Anthropic's mandatory max_tokens).
        expect(compile('gpt-5.1', gpt51, providerDefault).body).not.toHaveProperty('max_output_tokens')

        expect(() => compile('gpt-4o-mini', gpt4o, { ...providerDefault, temperature: 5 })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID', reason: 'preference-out-of-range' }))
        expect(() => compile('gpt-4o-mini', gpt4o, { ...providerDefault, maxOutputTokens: 1_000_000 })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID', reason: 'preference-out-of-range' }))
    })

    it('a reasoning-enabled constraint drops the temperature, never both together', () => {
        const constrained: ModelCapabilitiesV1 = {
            schemaVersion: 1, modelPattern: 'compat-x', protocol: 'openai-responses',
            reasoning: { kind: 'effort', values: ['low', 'high'], defaultValue: 'high', canDisable: false },
            temperature: { supported: true, min: 0, max: 2, defaultValue: 1 },
            constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }],
            parameterStyle: 'openai-responses.reasoning-effort',
        }
        const conflict = compile('compat-x', constrained, { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.4 })
        expect(conflict.body).toMatchObject({ reasoning: { effort: 'high' } })
        expect(conflict.body).not.toHaveProperty('temperature')
        expect(conflict.warnings).toEqual([expect.objectContaining({ code: 'CONFLICTING_OPTION', field: 'temperature' })])
        const alone = compile('compat-x', constrained, { ...providerDefault, temperature: 0.4 })
        expect(alone.body).toMatchObject({ temperature: 0.4 })
        expect(alone.body).not.toHaveProperty('reasoning')
    })

    it('unknown model keeps only the base fields regardless of preferences', () => {
        const compiled = compile('my-private-model', unknown, { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.1, maxOutputTokens: 512 })
        expect(compiled.body).toEqual({
            model: 'my-private-model',
            stream: true,
            store: false,
            instructions: 'You are a translator.',
            input: [{ role: 'user', content: 'Translate: hello' }],
        })
        expect(compiled.warnings.map((w) => w.field).sort()).toEqual(['maxOutputTokens', 'reasoning', 'temperature'])
        expect(compiled.effectivePreferences).toEqual(providerDefault)
    })

    it('puts a picture before the text of its message', () => {
        const compiled = compileOpenAIResponsesRequest({ model: 'gpt-5.1', capabilities: gpt51, preferences: providerDefault,
            messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'Read', image: { mimeType: 'image/jpeg', data: 'AAAA' } }] })
        expect(compiled.body.instructions).toBe('S')
        expect(compiled.body.input).toEqual([{ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' }, { type: 'input_text', text: 'Read' }] }])
    })

    it('joins several system messages, keeps assistant turns, omits instructions when there is no system message', () => {
        const compiled = compileOpenAIResponsesRequest({
            model: 'gpt-5.1', capabilities: gpt51, preferences: providerDefault,
            messages: [{ role: 'system', content: 'A' }, { role: 'system', content: 'B' }, { role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'u2' }],
        })
        expect(compiled.body.instructions).toBe('A\n\nB')
        expect(compiled.body.input).toEqual([{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'u2' }])
        const noSystem = compileOpenAIResponsesRequest({ model: 'gpt-5.1', capabilities: gpt51, preferences: providerDefault, messages: [{ role: 'user', content: 'only' }] })
        expect(noSystem.body).not.toHaveProperty('instructions')
        expect(noSystem.body.input).toEqual([{ role: 'user', content: 'only' }])
    })

    it('rejects an empty model, a foreign protocol profile and a prompt without user turns', () => {
        expect(() => compile(' ', gpt51, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID', reason: 'model-gone' }))
        const chat = profile('openai-chat', 'gpt-5.1')
        expect(() => compile('gpt-5.1', chat, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        expect(() => compileOpenAIResponsesRequest({ model: 'gpt-5.1', capabilities: gpt51, preferences: providerDefault, messages: [{ role: 'system', content: 'only' }] })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('the same effort selection is spelled differently on the two OpenAI protocols and never leaks across', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'high' } }
        const responses = compile('gpt-5.1', gpt51, prefs).body
        expect(responses).toMatchObject({ reasoning: { effort: 'high' } })
        expect(responses).not.toHaveProperty('reasoning_effort')
        expect(responses).not.toHaveProperty('messages')
    })

    it('does not mutate the input preferences', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'ultra' }, temperature: 0.3 }
        const snapshot = structuredClone(prefs)
        compile('gpt-5.1', gpt51, prefs)
        expect(prefs).toEqual(snapshot)
    })
})
