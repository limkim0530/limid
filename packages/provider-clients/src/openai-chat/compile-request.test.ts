import type { GenerationPreferences } from '@limid/contracts'
import type { ChatMessage } from '@limid/core'
import { unknownModelCapabilities, type ModelCapabilitiesV1 } from '@limid/model-capabilities'
import { describe, expect, it } from 'vitest'
import { compileOpenAIChatRequest } from './compile-request'
import { AZURE_DIALECT, CUSTOM_DIALECT, STANDARD_DIALECT } from './dialects'
import { profile } from '../test-utils/profile'

const messages: ChatMessage[] = [
    { role: 'system', content: 'You are a translator.' },
    { role: 'user', content: 'Translate: hello' },
]

const effortModel = profile('openai-chat', 'o4-mini')
const gpt51 = profile('openai-chat', 'gpt-5.1')
const plainModel = profile('openai-chat', 'gpt-4o-mini')
const budgetModel = profile('openai-chat', 'qwen3-235b-a22b')
const toggleModel: ModelCapabilitiesV1 = { ...profile('openai-chat', 'deepseek-reasoner'), temperature: { supported: false } }
const unknown = unknownModelCapabilities('openai-chat')

const providerDefault: GenerationPreferences = { reasoning: { mode: 'provider-default' } }

function compile(model: string, capabilities: ModelCapabilitiesV1, preferences: GenerationPreferences, dialect = STANDARD_DIALECT) {
    return compileOpenAIChatRequest({ model, messages, preferences, capabilities, dialect })
}

describe('compileOpenAIChatRequest — golden fixtures', () => {
    it('puts a picture before the text of its message and leaves the others alone', () => {
        const compiled = compileOpenAIChatRequest({ model: 'gpt-4o', preferences: providerDefault, capabilities: plainModel, dialect: STANDARD_DIALECT,
            messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'Read', image: { mimeType: 'image/jpeg', data: 'AAAA' } }] })
        expect(compiled.body.messages).toEqual([
            { role: 'system', content: 'S' },
            { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }, { type: 'text', text: 'Read' }] },
        ])
    })

    it('base request contains only model, stream, messages and stream_options', () => {
        const compiled = compile('gpt-4o-mini', plainModel, providerDefault)
        expect(compiled.body).toEqual({
            model: 'gpt-4o-mini',
            stream: true,
            stream_options: { include_usage: true },
            messages,
        })
        expect(compiled.warnings).toEqual([])
        expect(compiled.effectivePreferences).toEqual(providerDefault)
    })

    it('effort value goes into reasoning_effort for openai.reasoning-effort style', () => {
        const compiled = compile('o4-mini', effortModel, { reasoning: { mode: 'effort', value: 'high' } })
        expect(compiled.body).toMatchObject({ model: 'o4-mini', reasoning_effort: 'high' })
        expect(compiled.body).not.toHaveProperty('temperature')
        expect(compiled.warnings).toEqual([])
    })

    it('unknown effort is rejected with a warning and not sent', () => {
        const compiled = compile('o4-mini', effortModel, { reasoning: { mode: 'effort', value: 'ultra' } })
        expect(compiled.body).not.toHaveProperty('reasoning_effort')
        expect(compiled.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
        expect(compiled.effectivePreferences.reasoning).toEqual({ mode: 'provider-default' })
    })

    it('disabled maps to reasoning_effort=none only when the model lists none', () => {
        const can = compile('gpt-5.1', gpt51, { reasoning: { mode: 'disabled' } })
        expect(can.body).toMatchObject({ reasoning_effort: 'none' })
        expect(can.warnings).toEqual([])

        const cannot = compile('o4-mini', effortModel, { reasoning: { mode: 'disabled' } })
        expect(cannot.body).not.toHaveProperty('reasoning_effort')
        expect(cannot.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('budget goes into enable_thinking + thinking_budget for qwen.enable-thinking style', () => {
        const compiled = compile('qwen3-235b-a22b', budgetModel, { reasoning: { mode: 'budget', tokens: 4096 } })
        expect(compiled.body).toMatchObject({ enable_thinking: true, thinking_budget: 4096 })
        expect(compiled.body).not.toHaveProperty('reasoning_effort')
    })

    it('disabled thinking is explicit on qwen.enable-thinking style', () => {
        const compiled = compile('qwen3-235b-a22b', budgetModel, { reasoning: { mode: 'disabled' } })
        expect(compiled.body).toMatchObject({ enable_thinking: false })
        expect(compiled.body).not.toHaveProperty('thinking_budget')
    })

    it('never converts budget into effort or effort into budget', () => {
        const budgetOnEffort = compile('o4-mini', effortModel, { reasoning: { mode: 'budget', tokens: 2048 } })
        expect(budgetOnEffort.body).not.toHaveProperty('reasoning_effort')
        expect(budgetOnEffort.body).not.toHaveProperty('thinking_budget')
        expect(budgetOnEffort.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')

        const effortOnBudget = compile('qwen3-235b-a22b', budgetModel, { reasoning: { mode: 'effort', value: 'high' } })
        expect(effortOnBudget.body).not.toHaveProperty('enable_thinking')
        expect(effortOnBudget.body).not.toHaveProperty('reasoning_effort')
        expect(effortOnBudget.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('reasoning + temperature conflict: temperature is dropped, never both sent', () => {
        const compiled = compile('qwen3-235b-a22b', budgetModel, { reasoning: { mode: 'budget', tokens: 2048 }, temperature: 0.4 })
        expect(compiled.body).toMatchObject({ enable_thinking: true, thinking_budget: 2048 })
        expect(compiled.body).not.toHaveProperty('temperature')
        expect(compiled.warnings).toEqual([expect.objectContaining({ code: 'CONFLICTING_OPTION', field: 'temperature' })])
    })

    it('toggle model with no wire field sends nothing extra for enabled', () => {
        const compiled = compile('deepseek-reasoner', toggleModel, { reasoning: { mode: 'enabled' }, temperature: 0.5 })
        expect(Object.keys(compiled.body).sort()).toEqual(['messages', 'model', 'stream', 'stream_options'])
        expect(compiled.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'temperature' })])
    })

    it('temperature and max tokens are emitted when supported and in range', () => {
        const compiled = compile('gpt-4o-mini', plainModel, { ...providerDefault, temperature: 0.2, maxOutputTokens: 2048 })
        expect(compiled.body).toMatchObject({ temperature: 0.2, max_completion_tokens: 2048 })
    })

    it('dialect decides the max output tokens field spelling', () => {
        const prefs = { ...providerDefault, maxOutputTokens: 1024 }
        expect(compile('gpt-4o-mini', plainModel, prefs, STANDARD_DIALECT).body).toHaveProperty('max_completion_tokens', 1024)
        expect(compile('gpt-4o-mini', plainModel, prefs, AZURE_DIALECT).body).toHaveProperty('max_completion_tokens', 1024)
        const custom = compile('gpt-4o-mini', plainModel, prefs, CUSTOM_DIALECT).body
        expect(custom).toHaveProperty('max_tokens', 1024)
        expect(custom).not.toHaveProperty('max_completion_tokens')
    })

    it('out-of-range token limits refuse to compile', () => {
        expect(() => compile('gpt-4o-mini', plainModel, { ...providerDefault, maxOutputTokens: 1_000_000 })).toThrow(
            expect.objectContaining({ code: 'CONFIG_INVALID' })
        )
        expect(() => compile('qwen3-235b-a22b', budgetModel, { reasoning: { mode: 'budget', tokens: 10 } })).toThrow(
            expect.objectContaining({ code: 'CONFIG_INVALID' })
        )
        expect(() => compile('gpt-4o-mini', plainModel, { ...providerDefault, temperature: 5 })).toThrow(
            expect.objectContaining({ code: 'CONFIG_INVALID' })
        )
    })

    it('unknown model keeps only base fields regardless of preferences', () => {
        const compiled = compile('my-private-model', unknown, {
            reasoning: { mode: 'effort', value: 'high' },
            temperature: 0.1,
            maxOutputTokens: 512,
        })
        expect(compiled.body).toEqual({
            model: 'my-private-model',
            stream: true,
            stream_options: { include_usage: true },
            messages,
        })
        expect(compiled.warnings.map((w) => w.field).sort()).toEqual(['maxOutputTokens', 'reasoning', 'temperature'])
        expect(compiled.effectivePreferences).toEqual(providerDefault)
    })

    it('model switch: preferences from o4-mini do not leak into gpt-4o', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'high' } }
        const before = compile('o4-mini', effortModel, prefs)
        expect(before.body).toHaveProperty('reasoning_effort', 'high')

        const after = compile('gpt-4o', plainModel, prefs)
        expect(after.body).not.toHaveProperty('reasoning_effort')
        expect(after.effectivePreferences.reasoning).toEqual({ mode: 'provider-default' })
        expect(after.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
    })

    it('rejects an empty model and a foreign protocol profile', () => {
        expect(() => compile('  ', plainModel, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        const foreign = { ...plainModel, protocol: 'anthropic-messages' } as unknown as ModelCapabilitiesV1
        expect(() => compile('claude', foreign, providerDefault)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
    })

    it('does not mutate the input preferences', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'ultra' }, temperature: 0.3 }
        const snapshot = structuredClone(prefs)
        compile('o4-mini', effortModel, prefs)
        expect(prefs).toEqual(snapshot)
    })
})

describe('compileOpenAIChatRequest — compat.thinking-type and deepseek.thinking-effort', () => {
    const kimi: ModelCapabilitiesV1 = {
        schemaVersion: 1,
        modelPattern: 'kimi-k2.6',
        protocol: 'openai-chat',
        reasoning: { kind: 'toggle', canDisable: true },
        temperature: { supported: true, min: 0, max: 2, defaultValue: 1 },
        maxOutputTokens: { min: 1, max: 262_144 },
        parameterStyle: 'compat.thinking-type',
    }
    const deepseek: ModelCapabilitiesV1 = {
        schemaVersion: 1,
        modelPattern: 'deepseek-v4-flash',
        protocol: 'openai-chat',
        reasoning: { kind: 'effort', values: ['low', 'high', 'max'], defaultValue: 'high', canDisable: true },
        temperature: { supported: true, min: 0, max: 2, defaultValue: 1 },
        maxOutputTokens: { min: 1, max: 384_000 },
        parameterStyle: 'deepseek.thinking-effort',
    }

    it('thinking.type on / off / omitted for a toggle model', () => {
        const on = compile('kimi-k2.6', kimi, { reasoning: { mode: 'enabled' } })
        expect(on.body).toEqual({ model: 'kimi-k2.6', stream: true, stream_options: { include_usage: true }, messages, thinking: { type: 'enabled' } })
        expect(on.warnings).toEqual([])

        const off = compile('kimi-k2.6', kimi, { reasoning: { mode: 'disabled' } })
        expect(off.body).toMatchObject({ thinking: { type: 'disabled' } })
        expect(off.body).not.toHaveProperty('reasoning_effort')
        expect(off.body).not.toHaveProperty('enable_thinking')

        const none = compile('kimi-k2.6', kimi, providerDefault)
        expect(none.body).not.toHaveProperty('thinking')
    })

    it('a toggle model never receives effort or budget fields', () => {
        const effort = compile('kimi-k2.6', kimi, { reasoning: { mode: 'effort', value: 'high' } })
        expect(effort.body).not.toHaveProperty('thinking')
        expect(effort.body).not.toHaveProperty('reasoning_effort')
        expect(effort.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
        const budget = compile('kimi-k2.6', kimi, { reasoning: { mode: 'budget', tokens: 2048 } })
        expect(budget.body).not.toHaveProperty('thinking')
        expect(budget.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('temperature is unaffected by the thinking switch unless a constraint says otherwise', () => {
        const compiled = compile('kimi-k2.6', kimi, { reasoning: { mode: 'enabled' }, temperature: 0.3 })
        expect(compiled.body).toMatchObject({ thinking: { type: 'enabled' }, temperature: 0.3 })
        expect(compiled.warnings).toEqual([])
    })

    it('effort implies thinking enabled plus reasoning_effort for DeepSeek V4', () => {
        for (const value of ['low', 'high', 'max']) {
            const compiled = compile('deepseek-v4-flash', deepseek, { reasoning: { mode: 'effort', value } })
            expect(compiled.body).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: value })
            expect(compiled.warnings).toEqual([])
        }
    })

    it('disabled sends thinking.type=disabled without reasoning_effort; provider default sends nothing', () => {
        const off = compile('deepseek-v4-flash', deepseek, { reasoning: { mode: 'disabled' } })
        expect(off.body).toMatchObject({ thinking: { type: 'disabled' } })
        expect(off.body).not.toHaveProperty('reasoning_effort')
        expect(off.warnings).toEqual([])
        const none = compile('deepseek-v4-flash', deepseek, providerDefault)
        expect(none.body).not.toHaveProperty('thinking')
        expect(none.body).not.toHaveProperty('reasoning_effort')
    })

    it('unknown effort values and budgets are dropped, never converted', () => {
        const bad = compile('deepseek-v4-flash', deepseek, { reasoning: { mode: 'effort', value: 'ultra' } })
        expect(bad.body).not.toHaveProperty('thinking')
        expect(bad.body).not.toHaveProperty('reasoning_effort')
        expect(bad.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning' })])
        const budget = compile('deepseek-v4-flash', deepseek, { reasoning: { mode: 'budget', tokens: 4096 } })
        expect(budget.body).not.toHaveProperty('thinking')
        expect(budget.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('the same selection compiles differently per style and never leaks across', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'disabled' } }
        expect(compile('kimi-k2.6', kimi, prefs).body).toMatchObject({ thinking: { type: 'disabled' } })
        expect(compile('qwen3-235b-a22b', budgetModel, prefs).body).toMatchObject({ enable_thinking: false })
        expect(compile('qwen3-235b-a22b', budgetModel, prefs).body).not.toHaveProperty('thinking')
        expect(compile('gpt-5.1', gpt51, prefs).body).toMatchObject({ reasoning_effort: 'none' })
        expect(compile('gpt-5.1', gpt51, prefs).body).not.toHaveProperty('thinking')
    })
})
