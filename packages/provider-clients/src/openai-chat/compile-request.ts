import type { GenerationPreferences } from '@limid/contracts'
import { type ChatMessage, TranslationError } from '@limid/core'
import { isReasoningEnabled, type ModelCapabilitiesV1, type PreferenceWarning, validatePreferences } from '@limid/model-capabilities'
import type { JsonObject } from '../fetch-like'
import type { CompiledRequest } from '../shared/compiled-request'
import { imageDataUrl } from '../shared/image-data-url'
import type { OpenAIChatDialect } from './dialects'

export type { CompiledRequest }

export interface CompileOpenAIChatRequestInput {
    model: string
    messages: ChatMessage[]
    preferences: GenerationPreferences
    capabilities: ModelCapabilitiesV1
    dialect: OpenAIChatDialect
}

/**
 * Request Compiler for the OpenAI Chat Completions protocol.
 *
 * GenerationPreferences + ModelCapabilities + Dialect -> validated body.
 *
 * - Only parameters the capability profile explicitly supports are emitted.
 * - Unsupported preferences are dropped with warnings (UI shows the reset).
 * - Out-of-range values are a hard CONFIG_INVALID error: the user asked for
 *   something this model cannot accept and we do not guess a replacement.
 * - Each `parameterStyle` has its own branch; there is no generic mapping and
 *   budget/effort/toggle are never converted into one another.
 */
export function compileOpenAIChatRequest(input: CompileOpenAIChatRequestInput): CompiledRequest {
    if (input.capabilities.protocol !== 'openai-chat') {
        throw new TranslationError('CONFIG_INVALID', 'The capability profile does not belong to the OpenAI Chat protocol.')
    }
    if (input.model.trim().length === 0) {
        throw new TranslationError('CONFIG_INVALID', 'No model is configured for this provider.', { reason: 'model-gone' })
    }

    const validated = validatePreferences(input.preferences, input.capabilities)
    const outOfRange = validated.warnings.find((w) => w.code === 'OUT_OF_RANGE')
    if (outOfRange) {
        throw new TranslationError('CONFIG_INVALID', outOfRange.message, { reason: 'preference-out-of-range' })
    }

    const body: JsonObject = {
        model: input.model,
        stream: true,
        messages: input.messages.map((m) => ({ role: m.role, content: m.image
            ? [{ type: 'image_url', image_url: { url: imageDataUrl(m.image) } }, { type: 'text', text: m.content }]
            : m.content })),
    }
    if (input.dialect.supportsStreamUsage) {
        body.stream_options = { include_usage: true }
    }

    const effective: GenerationPreferences = { ...validated.effective }
    const warnings = [...validated.warnings]

    if (effective.temperature !== undefined) {
        body.temperature = effective.temperature
    }
    if (effective.maxOutputTokens !== undefined) {
        body[input.dialect.maxOutputTokensField] = effective.maxOutputTokens
    }

    applyReasoning(body, effective, input.capabilities, warnings)

    return { body, warnings, effectivePreferences: effective }
}

function applyReasoning(
    body: JsonObject,
    effective: GenerationPreferences,
    capabilities: ModelCapabilitiesV1,
    warnings: PreferenceWarning[]
): void {
    const selection = effective.reasoning
    if (selection.mode === 'provider-default') {
        return
    }

    switch (capabilities.parameterStyle) {
        case 'none':
            // validatePreferences already reset anything a `none` model cannot
            // do. The only selection that can reach here is `enabled` on a
            // toggle model that exposes no wire field (always-on reasoning).
            if (selection.mode !== 'enabled') {
                dropReasoning(effective, warnings, 'This model exposes no reasoning parameter.')
            }
            return

        case 'openai.reasoning-effort':
            if (selection.mode === 'effort') {
                body.reasoning_effort = selection.value
                return
            }
            if (selection.mode === 'disabled' && capabilities.reasoning.kind === 'effort') {
                if (capabilities.reasoning.values.includes('none')) {
                    body.reasoning_effort = 'none'
                    return
                }
                dropReasoning(effective, warnings, 'This model cannot disable reasoning through reasoning_effort.')
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts reasoning effort levels.')
            return

        case 'qwen.enable-thinking':
            if (selection.mode === 'disabled') {
                body.enable_thinking = false
                return
            }
            if (selection.mode === 'budget') {
                body.enable_thinking = true
                body.thinking_budget = selection.tokens
                return
            }
            if (selection.mode === 'enabled') {
                body.enable_thinking = true
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts a thinking toggle and token budget.')
            return

        case 'compat.thinking-type':
            // `thinking: { type }` on Chat Completions (Kimi, GLM and compatible endpoints).
            if (selection.mode === 'enabled') {
                body.thinking = { type: 'enabled' }
                return
            }
            if (selection.mode === 'disabled') {
                body.thinking = { type: 'disabled' }
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts a thinking on/off switch.')
            return

        case 'deepseek.thinking-effort':
            // DeepSeek V4: an effort level implies thinking on; `disabled` switches it off.
            if (selection.mode === 'effort') {
                body.thinking = { type: 'enabled' }
                body.reasoning_effort = selection.value
                return
            }
            if (selection.mode === 'disabled') {
                body.thinking = { type: 'disabled' }
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts reasoning effort levels or off.')
            return
    }
}

function dropReasoning(effective: GenerationPreferences, warnings: PreferenceWarning[], message: string): void {
    // Defensive: validatePreferences should have prevented this combination.
    // Never send a field the style cannot express; fall back to provider default.
    if (isReasoningEnabled(effective.reasoning) || effective.reasoning.mode === 'disabled') {
        effective.reasoning = { mode: 'provider-default' }
        // Protocol-level compile fallbacks share one sub-code; `message` keeps the specific English detail.
        warnings.push({ code: 'UNSUPPORTED_OPTION', field: 'reasoning', reason: 'reasoning-unsupported', message })
    }
}
