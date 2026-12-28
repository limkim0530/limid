import type { GenerationPreferences } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import type { ModelCapabilitiesV1 } from './types'
import { unknownModelCapabilities } from './unknown-model'
import { isReasoningEnabled, validatePreferences } from './validate-preferences'

const effortModel: ModelCapabilitiesV1 = {
    schemaVersion: 1,
    modelPattern: 'o4-mini*',
    protocol: 'openai-chat',
    reasoning: { kind: 'effort', values: ['low', 'medium', 'high'], canDisable: false },
    temperature: { supported: false },
    maxOutputTokens: { min: 1, max: 100_000 },
    parameterStyle: 'openai.reasoning-effort',
}

const plainModel: ModelCapabilitiesV1 = {
    schemaVersion: 1,
    modelPattern: 'gpt-4o*',
    protocol: 'openai-chat',
    reasoning: { kind: 'unsupported' },
    temperature: { supported: true, min: 0, max: 2 },
    maxOutputTokens: { min: 1, max: 16_384 },
    parameterStyle: 'none',
}

const budgetModel: ModelCapabilitiesV1 = {
    schemaVersion: 1,
    modelPattern: 'qwen3-*',
    protocol: 'openai-chat',
    reasoning: { kind: 'budget', minTokens: 1_024, maxTokens: 38_912, canDisable: true },
    temperature: { supported: true, min: 0, max: 2 },
    constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }],
    parameterStyle: 'qwen.enable-thinking',
}

const toggleModel: ModelCapabilitiesV1 = {
    schemaVersion: 1,
    modelPattern: 'deepseek-reasoner',
    protocol: 'openai-chat',
    reasoning: { kind: 'toggle', canDisable: false },
    temperature: { supported: false },
    parameterStyle: 'none',
}

describe('validatePreferences', () => {
    it('keeps compatible preferences untouched', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'high' }, maxOutputTokens: 4096 }
        const result = validatePreferences(prefs, effortModel)
        expect(result.effective).toEqual(prefs)
        expect(result.warnings).toEqual([])
        expect(result.changed).toBe(false)
    })

    it('rejects unknown effort values with a warning and falls back to provider-default', () => {
        const result = validatePreferences({ reasoning: { mode: 'effort', value: 'xhigh' } }, effortModel)
        expect(result.effective.reasoning).toEqual({ mode: 'provider-default' })
        expect(result.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'reasoning', reason: 'reasoning-effort-value', value: 'xhigh' })])
    })

    it('does not convert budget into effort or vice versa', () => {
        const budgetOnEffort = validatePreferences({ reasoning: { mode: 'budget', tokens: 2048 } }, effortModel)
        expect(budgetOnEffort.effective.reasoning).toEqual({ mode: 'provider-default' })
        expect(budgetOnEffort.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')

        const effortOnBudget = validatePreferences({ reasoning: { mode: 'effort', value: 'high' } }, budgetModel)
        expect(effortOnBudget.effective.reasoning).toEqual({ mode: 'provider-default' })
        expect(effortOnBudget.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('flags out-of-range budgets without clamping', () => {
        const result = validatePreferences({ reasoning: { mode: 'budget', tokens: 100 } }, budgetModel)
        expect(result.effective.reasoning).toEqual({ mode: 'provider-default' })
        expect(result.warnings).toEqual([expect.objectContaining({ code: 'OUT_OF_RANGE', field: 'reasoning', reason: 'reasoning-budget-out-of-range', min: budgetModel.reasoning.kind === 'budget' ? budgetModel.reasoning.minTokens : -1 })])
    })

    it('respects canDisable', () => {
        const cannot = validatePreferences({ reasoning: { mode: 'disabled' } }, effortModel)
        expect(cannot.effective.reasoning).toEqual({ mode: 'provider-default' })
        expect(cannot.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')

        const can = validatePreferences({ reasoning: { mode: 'disabled' } }, budgetModel)
        expect(can.effective.reasoning).toEqual({ mode: 'disabled' })
        expect(can.warnings).toEqual([])
    })

    it('treats disabling reasoning on a non-reasoning model as unsupported, not as a no-op', () => {
        const result = validatePreferences({ reasoning: { mode: 'disabled' } }, plainModel)
        expect(result.effective.reasoning).toEqual({ mode: 'provider-default' })
        expect(result.warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('handles toggle models', () => {
        expect(validatePreferences({ reasoning: { mode: 'enabled' } }, toggleModel).effective.reasoning).toEqual({ mode: 'enabled' })
        expect(validatePreferences({ reasoning: { mode: 'enabled' } }, plainModel).effective.reasoning).toEqual({ mode: 'provider-default' })
        expect(validatePreferences({ reasoning: { mode: 'disabled' } }, toggleModel).warnings[0]?.code).toBe('UNSUPPORTED_OPTION')
    })

    it('drops temperature on models that do not support it', () => {
        const result = validatePreferences({ reasoning: { mode: 'provider-default' }, temperature: 0.3 }, effortModel)
        expect(result.effective.temperature).toBeUndefined()
        expect(result.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTION', field: 'temperature' })])
    })

    it('flags out-of-range temperature and max tokens', () => {
        const result = validatePreferences({ reasoning: { mode: 'provider-default' }, temperature: 2.5, maxOutputTokens: 999_999 }, plainModel)
        expect(result.effective).toEqual({ reasoning: { mode: 'provider-default' } })
        expect(result.warnings.map((w) => [w.code, w.field])).toEqual([
            ['OUT_OF_RANGE', 'temperature'],
            ['OUT_OF_RANGE', 'maxOutputTokens'],
        ])
    })

    it('applies reasoning-enabled constraints so temperature and reasoning are never both sent', () => {
        const result = validatePreferences({ reasoning: { mode: 'budget', tokens: 4096 }, temperature: 0.5 }, budgetModel)
        expect(result.effective).toEqual({ reasoning: { mode: 'budget', tokens: 4096 } })
        expect(result.warnings).toEqual([expect.objectContaining({ code: 'CONFLICTING_OPTION', field: 'temperature' })])

        const defaultReasoning = validatePreferences({ reasoning: { mode: 'provider-default' }, temperature: 0.5 }, budgetModel)
        expect(defaultReasoning.effective.temperature).toBe(0.5)
    })

    it('isReasoningEnabled treats an explicit effort of none as off', () => {
        expect(isReasoningEnabled({ mode: 'effort', value: 'none' })).toBe(false)
        expect(isReasoningEnabled({ mode: 'effort', value: 'low' })).toBe(true)
        expect(isReasoningEnabled({ mode: 'budget', tokens: 1024 })).toBe(true)
        expect(isReasoningEnabled({ mode: 'enabled' })).toBe(true)
        expect(isReasoningEnabled({ mode: 'disabled' })).toBe(false)
        expect(isReasoningEnabled({ mode: 'provider-default' })).toBe(false)
    })

    it('resets everything on an unknown model', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.2, maxOutputTokens: 1024 }
        const result = validatePreferences(prefs, unknownModelCapabilities('openai-chat'))
        expect(result.effective).toEqual({ reasoning: { mode: 'provider-default' } })
        expect(result.warnings.map((w) => w.field)).toEqual(['reasoning', 'temperature', 'maxOutputTokens'])
    })

    it('model switch: preferences valid for o4-mini become provider-default on gpt-4o with an explicit warning', () => {
        const prefs: GenerationPreferences = { reasoning: { mode: 'effort', value: 'high' } }
        const before = validatePreferences(prefs, effortModel)
        expect(before.changed).toBe(false)
        const after = validatePreferences(prefs, plainModel)
        expect(after.changed).toBe(true)
        expect(after.effective.reasoning).toEqual({ mode: 'provider-default' })
    })
})
