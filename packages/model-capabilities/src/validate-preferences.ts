import type { GenerationPreferences, ReasoningSelection } from '@limid/contracts'
import type { ModelCapabilitiesV1 } from './types'

export type PreferenceWarningCode = 'UNSUPPORTED_OPTION' | 'OUT_OF_RANGE' | 'CONFLICTING_OPTION'

export type PreferenceWarningReason =
    | 'temperature-unsupported'
    | 'temperature-out-of-range'
    | 'temperature-conflicts-reasoning'
    | 'max-tokens-unsupported'
    | 'max-tokens-out-of-range'
    | 'reasoning-unsupported'
    | 'reasoning-cannot-disable'
    | 'reasoning-effort-unsupported'
    | 'reasoning-effort-value'
    | 'reasoning-budget-unsupported'
    | 'reasoning-budget-out-of-range'
    | 'reasoning-toggle-unsupported'

export interface PreferenceWarning {
    code: PreferenceWarningCode
    field: 'reasoning' | 'temperature' | 'maxOutputTokens'
    /** Stable sub-code the UI localizes; `message` is the English fallback. */
    reason: PreferenceWarningReason
    message: string
    min?: number
    max?: number
    value?: string
}

export interface ValidatedPreferences {
    /** Preferences that will actually take effect for this model. */
    effective: GenerationPreferences
    warnings: PreferenceWarning[]
    /**
     * True when at least one preference was reset because the model cannot
     * honour it. Callers that persist preferences should treat OUT_OF_RANGE as
     * a hard error rather than silently saving the reset value.
     */
    changed: boolean
}

/**
 * Reconcile user intent with what a model accepts.
 *
 * - Unsupported options are reset to `provider-default` / omitted with an
 *   UNSUPPORTED_OPTION warning (typical after switching models).
 * - Values outside the model's declared range produce OUT_OF_RANGE and are
 *   omitted; nothing is clamped or converted.
 * - Constraint conflicts (e.g. reasoning enabled disables temperature) produce
 *   CONFLICTING_OPTION and drop the lower-priority field so that both are
 *   never sent together.
 * - effort / budget / toggle keep their own semantics; there is no implicit
 *   conversion between them.
 */
export function validatePreferences(preferences: GenerationPreferences, capabilities: ModelCapabilitiesV1): ValidatedPreferences {
    const warnings: PreferenceWarning[] = []

    const reasoning = validateReasoning(preferences.reasoning, capabilities, warnings)
    const effective: GenerationPreferences = { reasoning }

    if (preferences.temperature !== undefined) {
        const temperature = capabilities.temperature
        if (!temperature.supported) {
            warnings.push({
                code: 'UNSUPPORTED_OPTION',
                field: 'temperature',
                reason: 'temperature-unsupported',
                message: 'This model does not accept a temperature; the provider default is used.',
            })
        } else if (preferences.temperature < temperature.min || preferences.temperature > temperature.max) {
            warnings.push({
                code: 'OUT_OF_RANGE',
                field: 'temperature',
                reason: 'temperature-out-of-range',
                message: `Temperature must be between ${temperature.min} and ${temperature.max}.`,
                min: temperature.min,
                max: temperature.max,
            })
        } else if (isReasoningEnabled(reasoning) && hasConstraint(capabilities, 'temperature')) {
            warnings.push({
                code: 'CONFLICTING_OPTION',
                field: 'temperature',
                reason: 'temperature-conflicts-reasoning',
                message: 'Temperature is ignored while reasoning is enabled on this model.',
            })
        } else {
            effective.temperature = preferences.temperature
        }
    }

    if (preferences.maxOutputTokens !== undefined) {
        const range = capabilities.maxOutputTokens
        if (!range) {
            warnings.push({
                code: 'UNSUPPORTED_OPTION',
                field: 'maxOutputTokens',
                reason: 'max-tokens-unsupported',
                message: 'Output token limits are not confirmed for this model; the provider default is used.',
            })
        } else if (preferences.maxOutputTokens < range.min || preferences.maxOutputTokens > range.max) {
            warnings.push({
                code: 'OUT_OF_RANGE',
                field: 'maxOutputTokens',
                reason: 'max-tokens-out-of-range',
                message: `Max output tokens must be between ${range.min} and ${range.max}.`,
                min: range.min,
                max: range.max,
            })
        } else {
            effective.maxOutputTokens = preferences.maxOutputTokens
        }
    }

    return { effective, warnings, changed: warnings.length > 0 }
}

function validateReasoning(
    selection: ReasoningSelection,
    capabilities: ModelCapabilitiesV1,
    warnings: PreferenceWarning[]
): ReasoningSelection {
    const capability = capabilities.reasoning
    const fallback: ReasoningSelection = { mode: 'provider-default' }

    switch (selection.mode) {
        case 'provider-default':
            return selection
        case 'disabled':
            if (capability.kind === 'unsupported') {
                warnings.push({
                    code: 'UNSUPPORTED_OPTION',
                    field: 'reasoning',
                    reason: 'reasoning-unsupported',
                    message: 'This model has no reasoning to disable; the provider default is used.',
                })
                return fallback
            }
            if (!capability.canDisable) {
                warnings.push({
                    code: 'UNSUPPORTED_OPTION',
                    field: 'reasoning',
                    reason: 'reasoning-cannot-disable',
                    message: 'Reasoning cannot be turned off for this model; the provider default is used.',
                })
                return fallback
            }
            return selection
        case 'effort':
            if (capability.kind !== 'effort') {
                warnings.push({
                    code: 'UNSUPPORTED_OPTION',
                    field: 'reasoning',
                    reason: 'reasoning-effort-unsupported',
                    message: 'This model does not use reasoning effort levels; the provider default is used.',
                })
                return fallback
            }
            if (!capability.values.includes(selection.value)) {
                warnings.push({
                    code: 'UNSUPPORTED_OPTION',
                    field: 'reasoning',
                    reason: 'reasoning-effort-value',
                    message: `Effort "${selection.value}" is not accepted by this model; the provider default is used.`,
                    value: selection.value,
                })
                return fallback
            }
            return selection
        case 'budget':
            if (capability.kind !== 'budget') {
                warnings.push({
                    code: 'UNSUPPORTED_OPTION',
                    field: 'reasoning',
                    reason: 'reasoning-budget-unsupported',
                    message: 'This model does not use a reasoning token budget; the provider default is used.',
                })
                return fallback
            }
            if (selection.tokens < capability.minTokens || selection.tokens > capability.maxTokens) {
                warnings.push({
                    code: 'OUT_OF_RANGE',
                    field: 'reasoning',
                    reason: 'reasoning-budget-out-of-range',
                    message: `Reasoning budget must be between ${capability.minTokens} and ${capability.maxTokens} tokens.`,
                    min: capability.minTokens,
                    max: capability.maxTokens,
                })
                return fallback
            }
            return selection
        case 'enabled':
            if (capability.kind !== 'toggle') {
                warnings.push({
                    code: 'UNSUPPORTED_OPTION',
                    field: 'reasoning',
                    reason: 'reasoning-toggle-unsupported',
                    message: 'This model does not expose a reasoning on/off switch; the provider default is used.',
                })
                return fallback
            }
            return selection
    }
}

export function isReasoningEnabled(selection: ReasoningSelection): boolean {
    // Explicit effort 'none' means no reasoning (gpt-5.1 ladder), so temperature stays usable.
    if (selection.mode === 'effort') return selection.value !== 'none'
    return selection.mode === 'budget' || selection.mode === 'enabled'
}

function hasConstraint(capabilities: ModelCapabilitiesV1, field: 'temperature' | 'topP'): boolean {
    return (capabilities.constraints ?? []).some((c) => c.when === 'reasoning-enabled' && c.disable === field)
}
