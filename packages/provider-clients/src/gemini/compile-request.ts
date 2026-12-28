import type { GenerationPreferences } from '@limid/contracts'
import { type ChatMessage, TranslationError } from '@limid/core'
import { isReasoningEnabled, type ModelCapabilitiesV1, type PreferenceWarning, validatePreferences } from '@limid/model-capabilities'
import type { JsonObject } from '../fetch-like'
import type { CompiledRequest } from '../shared/compiled-request'

export interface CompileGeminiRequestInput {
    model: string
    messages: ChatMessage[]
    preferences: GenerationPreferences
    capabilities: ModelCapabilitiesV1
}

/**
 * Request Compiler for the Gemini GenerateContent protocol.
 *
 * - `system` messages go to `systemInstruction.parts`, `assistant` becomes the `model` role;
 * - `generationConfig` is only present when it carries a field;
 * - `gemini.thinking-level`: effort -> `thinkingConfig.thinkingLevel` (lower case, as in
 *   Google's REST examples); provider-default omits it; thinking cannot be disabled;
 * - `gemini.thinking-budget`: budget -> `thinkingConfig.thinkingBudget`, disabled -> `0`,
 *   provider-default omits it (dynamic budget);
 * - `maxOutputTokens` only when the user set it (it also caps thinking tokens).
 * Thought summaries are never requested.
 */
export function compileGeminiRequest(input: CompileGeminiRequestInput): CompiledRequest {
    if (input.capabilities.protocol !== 'gemini-generate-content') {
        throw new TranslationError('CONFIG_INVALID', 'The capability profile does not belong to the Gemini protocol.')
    }
    if (input.model.trim().length === 0) {
        throw new TranslationError('CONFIG_INVALID', 'No model is configured for this provider.', { reason: 'model-gone' })
    }

    const validated = validatePreferences(input.preferences, input.capabilities)
    const outOfRange = validated.warnings.find((w) => w.code === 'OUT_OF_RANGE')
    if (outOfRange) {
        throw new TranslationError('CONFIG_INVALID', outOfRange.message, { reason: 'preference-out-of-range' })
    }

    const effective: GenerationPreferences = { ...validated.effective }
    const warnings = [...validated.warnings]

    const systemParts = input.messages.filter((m) => m.role === 'system').map((m) => ({ text: m.content }))
    const contents = input.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [
            ...(m.image ? [{ inlineData: { mimeType: m.image.mimeType, data: m.image.data } }] : []),
            { text: m.content },
        ] }))
    if (contents.length === 0) {
        throw new TranslationError('CONFIG_INVALID', 'The action produced no user message to send.')
    }

    const generationConfig: JsonObject = {}
    if (effective.temperature !== undefined) {
        generationConfig.temperature = effective.temperature
    }
    if (effective.maxOutputTokens !== undefined) {
        generationConfig.maxOutputTokens = effective.maxOutputTokens
    }
    applyThinking(generationConfig, effective, input.capabilities, warnings)

    const body: JsonObject = {
        ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
        contents,
        ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    }
    return { body, warnings, effectivePreferences: effective }
}

function applyThinking(generationConfig: JsonObject, effective: GenerationPreferences, capabilities: ModelCapabilitiesV1, warnings: PreferenceWarning[]): void {
    const selection = effective.reasoning
    if (selection.mode === 'provider-default') {
        return
    }
    switch (capabilities.parameterStyle) {
        case 'gemini.thinking-level':
            if (selection.mode === 'effort') {
                generationConfig.thinkingConfig = { thinkingLevel: selection.value }
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts a thinking level and cannot turn thinking off.')
            return

        case 'gemini.thinking-budget':
            if (selection.mode === 'budget') {
                generationConfig.thinkingConfig = { thinkingBudget: selection.tokens }
                return
            }
            if (selection.mode === 'disabled') {
                generationConfig.thinkingConfig = { thinkingBudget: 0 }
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts a thinking token budget.')
            return

        default:
            dropReasoning(effective, warnings, 'This model exposes no thinking parameter.')
            return
    }
}

function dropReasoning(effective: GenerationPreferences, warnings: PreferenceWarning[], message: string): void {
    if (isReasoningEnabled(effective.reasoning) || effective.reasoning.mode === 'disabled') {
        effective.reasoning = { mode: 'provider-default' }
        // Protocol-level compile fallbacks share one sub-code; `message` keeps the specific English detail.
        warnings.push({ code: 'UNSUPPORTED_OPTION', field: 'reasoning', reason: 'reasoning-unsupported', message })
    }
}
