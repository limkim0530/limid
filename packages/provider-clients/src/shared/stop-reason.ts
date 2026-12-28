import { TranslationError } from '@limid/core'

export type StopOutcome = 'completed' | 'truncated' | 'blocked' | 'interrupted'

/**
 * How Chat Completions `finish_reason` and Anthropic `stop_reason` values end an answer.
 * One table for both, because gateways translate between the two formats and keep the
 * original value. Lower case; vendors' own values are named where they are not obvious.
 */
const OUTCOMES = new Map<string, StopOutcome>([
    ['stop', 'completed'],
    ['end_turn', 'completed'],
    ['stop_sequence', 'completed'],
    // Self-hosted inference servers.
    ['eos', 'completed'],
    ['eos_token', 'completed'],
    ['length', 'truncated'],
    ['max_tokens', 'truncated'],
    ['model_context_window_exceeded', 'truncated'],
    ['content_filter', 'blocked'],
    ['refusal', 'blocked'],
    // GLM's safety review.
    ['sensitive', 'blocked'],
])

/**
 * Anything not listed is an interruption: GLM's `network_error`, DeepSeek's
 * `insufficient_system_resource`, a tool call nobody asked for, a value added later.
 * The text stays on screen with a warning, while a wrong "completed" would hide the gap.
 */
export function stopOutcome(reason: string): StopOutcome {
    return OUTCOMES.get(reason.toLowerCase()) ?? 'interrupted'
}

/** The provider ended the answer before it was finished. Only a short identifier is named, never free text. */
export function stoppedEarlyError(reason: unknown): TranslationError {
    const named = typeof reason === 'string' && /^[\w-]{1,64}$/.test(reason)
    return new TranslationError('STREAM_INTERRUPTED', named ? `The provider stopped generating (${reason}).` : 'The provider stopped generating early.', { reason: 'stream-stopped' })
}
