import type { GenerationPreferences } from '@limid/contracts'
import { type ChatMessage, TranslationError } from '@limid/core'
import { isReasoningEnabled, type ModelCapabilitiesV1, type PreferenceWarning, validatePreferences } from '@limid/model-capabilities'
import type { JsonObject } from '../fetch-like'
import type { CompiledRequest } from '../shared/compiled-request'
import { imageDataUrl } from '../shared/image-data-url'

export interface CompileOpenAIResponsesRequestInput {
    model: string
    messages: ChatMessage[]
    preferences: GenerationPreferences
    capabilities: ModelCapabilitiesV1
}

/**
 * Request Compiler for the OpenAI Responses protocol.
 *
 * - stateless and unretained: `store: false` is always sent (the API defaults
 *   to keeping responses for 30 days; translation text must not be retained);
 * - `system` messages become the top-level `instructions`, joined by blank lines;
 *   `input` carries the user / assistant turns as `{ role, content }` items;
 * - `max_output_tokens` and `temperature` only when the user set them and the
 *   profile allows them; no `stream_options` (usage rides `response.completed`);
 * - `openai-responses.reasoning-effort`: effort -> `reasoning: { effort }`,
 *   disabled -> `reasoning: { effort: 'none' }` when the ladder lists `none`,
 *   provider-default -> no `reasoning` field;
 * - never sent: `messages`, `reasoning.summary`, `text`, `tools`, `tool_choice`,
 *   `previous_response_id`, `conversation`, `include`, `truncation`, `metadata`,
 *   `user`, `service_tier`.
 */
export function compileOpenAIResponsesRequest(input: CompileOpenAIResponsesRequestInput): CompiledRequest {
    if (input.capabilities.protocol !== 'openai-responses') {
        throw new TranslationError('CONFIG_INVALID', 'The capability profile does not belong to the OpenAI Responses protocol.')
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

    const instructions = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n')
    const turns = input.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.image
            ? [{ type: 'input_image', image_url: imageDataUrl(m.image) }, { type: 'input_text', text: m.content }]
            : m.content }))
    if (turns.length === 0) {
        throw new TranslationError('CONFIG_INVALID', 'The action produced no user message to send.')
    }

    const body: JsonObject = {
        model: input.model,
        stream: true,
        store: false,
        ...(instructions.length > 0 ? { instructions } : {}),
        input: turns,
    }
    if (effective.temperature !== undefined) {
        body.temperature = effective.temperature
    }
    if (effective.maxOutputTokens !== undefined) {
        body.max_output_tokens = effective.maxOutputTokens
    }

    applyReasoning(body, effective, input.capabilities, warnings)

    return { body, warnings, effectivePreferences: effective }
}

function applyReasoning(body: JsonObject, effective: GenerationPreferences, capabilities: ModelCapabilitiesV1, warnings: PreferenceWarning[]): void {
    const selection = effective.reasoning
    if (selection.mode === 'provider-default') {
        return
    }
    switch (capabilities.parameterStyle) {
        case 'openai-responses.reasoning-effort':
            if (selection.mode === 'effort') {
                body.reasoning = { effort: selection.value }
                return
            }
            if (selection.mode === 'disabled' && capabilities.reasoning.kind === 'effort') {
                if (capabilities.reasoning.values.includes('none')) {
                    body.reasoning = { effort: 'none' }
                    return
                }
                dropReasoning(effective, warnings, 'This model cannot disable reasoning through reasoning.effort.')
                return
            }
            dropReasoning(effective, warnings, 'This model only accepts reasoning effort levels.')
            return

        default:
            // `none` profiles never emit reasoning fields. validatePreferences already reset anything a
            // `none` model cannot do; the only selection that can reach here is `enabled` on a toggle
            // model that exposes no wire field (always-on reasoning), which sends nothing extra.
            if (selection.mode !== 'enabled') {
                dropReasoning(effective, warnings, 'This model exposes no reasoning parameter.')
            }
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
