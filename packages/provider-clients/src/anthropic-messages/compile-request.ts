import type { GenerationPreferences } from '@limid/contracts'
import { type ChatMessage, TranslationError } from '@limid/core'
import { isReasoningEnabled, type ModelCapabilitiesV1, type PreferenceWarning, validatePreferences } from '@limid/model-capabilities'
import type { JsonObject } from '../fetch-like'
import type { CompiledRequest } from '../shared/compiled-request'

export interface CompileAnthropicMessagesRequestInput {
    model: string
    messages: ChatMessage[]
    preferences: GenerationPreferences
    capabilities: ModelCapabilitiesV1
}

/** `max_tokens` when neither the user nor the catalog names a limit. */
export const ANTHROPIC_UNKNOWN_MODEL_MAX_TOKENS = 8_192

/**
 * Request Compiler for the Anthropic Messages protocol.
 *
 * - `system` messages go to the top-level `system` field (there is no system role);
 * - `max_tokens` is mandatory: user setting > catalog maximum > 8,192;
 * - `anthropic.adaptive-effort`: effort -> `thinking.adaptive` + `output_config.effort`,
 *   disabled -> `thinking.disabled`, provider-default -> no `thinking` field;
 * - `anthropic.thinking-budget`: budget -> `thinking.enabled` + `budget_tokens`
 *   (must stay below `max_tokens`), disabled / provider-default -> no `thinking`;
 * - temperature only when the profile allows it and no constraint drops it.
 * Thinking summaries are never requested.
 */
export function compileAnthropicMessagesRequest(input: CompileAnthropicMessagesRequestInput): CompiledRequest {
    if (input.capabilities.protocol !== 'anthropic-messages') {
        throw new TranslationError('CONFIG_INVALID', 'The capability profile does not belong to the Anthropic Messages protocol.')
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

    const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n')
    const messages = input.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.image
            ? [{ type: 'image', source: { type: 'base64', media_type: m.image.mimeType, data: m.image.data } }, { type: 'text', text: m.content }]
            : m.content }))
    if (messages.length === 0) {
        throw new TranslationError('CONFIG_INVALID', 'The action produced no user message to send.')
    }

    const maxTokens = effective.maxOutputTokens ?? input.capabilities.maxOutputTokens?.max ?? ANTHROPIC_UNKNOWN_MODEL_MAX_TOKENS
    const body: JsonObject = {
        model: input.model,
        max_tokens: maxTokens,
        stream: true,
        ...(system.length > 0 ? { system } : {}),
        messages,
    }
    if (effective.temperature !== undefined) {
        body.temperature = effective.temperature
    }

    applyReasoning(body, effective, input.capabilities, warnings, maxTokens)

    return { body, warnings, effectivePreferences: effective }
}

function applyReasoning(body: JsonObject, effective: GenerationPreferences, capabilities: ModelCapabilitiesV1, warnings: PreferenceWarning[], maxTokens: number): void {
    const selection = effective.reasoning
    if (selection.mode === 'provider-default') {
        return
    }
    switch (capabilities.parameterStyle) {
        case 'anthropic.adaptive-effort':
            if (selection.mode === 'effort') {
                body.thinking = { type: 'adaptive' }
                body.output_config = { effort: selection.value }
                return
            }
            if (selection.mode === 'disabled') {
                body.thinking = { type: 'disabled' }
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts an adaptive thinking effort level.')
            return

        case 'anthropic.thinking-budget':
            if (selection.mode === 'budget') {
                if (selection.tokens >= maxTokens) {
                    throw new TranslationError('CONFIG_INVALID', `The thinking budget (${selection.tokens}) must be smaller than the output limit (${maxTokens}).`, { reason: 'thinking-budget-too-large' })
                }
                body.thinking = { type: 'enabled', budget_tokens: selection.tokens }
                return
            }
            if (selection.mode === 'disabled') {
                // Omitting `thinking` is how this family runs without extended thinking.
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts a thinking token budget.')
            return

        default:
            // `none` profiles (unknown models) never emit thinking fields; validatePreferences
            // already reset anything else, so only defensive fallthrough remains.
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
