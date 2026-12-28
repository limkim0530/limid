import type { ActionSettings } from '@limid/contracts'
import { buildActionPrompt } from '../actions/build-action-prompt'
import { isAbortError, isTranslationError, toPublicError, TranslationError } from './errors'
import type { AbortSignalLike, ChatGateway, ChatMessage, TranslationEvent, TranslationInput } from './types'

export interface TranslateSelectionDeps {
    gateway: ChatGateway
    action?: ActionSettings
    /** Single words get a dictionary prompt when the action is translate. */
    dictionaryMode?: boolean
    wordPreviewPrompt?: ChatMessage[] | undefined
}

/**
 * Translate one piece of selected text as a stream of events.
 *
 * Guarantees:
 * - exactly one terminal event (completed | failed | cancelled);
 * - nothing is yielded after the terminal event;
 * - cancellation via the signal wins over any provider error;
 * - a signal aborted with a TranslationError reason (e.g. REQUEST_TIMEOUT)
 *   surfaces as `failed` with that error, not as `cancelled`.
 */
export async function* translateSelection(
    input: TranslationInput,
    deps: TranslateSelectionDeps,
    signal: AbortSignalLike
): AsyncGenerator<TranslationEvent, void, undefined> {
    if (signal.aborted) {
        yield terminalForAbort(signal)
        return
    }

    yield { type: 'started' }

    let text = ''

    try {
        const messages = buildActionPrompt(input, deps.action, { dictionaryMode: deps.dictionaryMode ?? false, wordPreviewPrompt: deps.wordPreviewPrompt })
        for await (const event of deps.gateway.stream({ messages }, signal)) {
            if (signal.aborted) {
                yield terminalForAbort(signal)
                return
            }
            if (event.type === 'delta') {
                if (event.text.length === 0) {
                    continue
                }
                text += event.text
                yield { type: 'delta', text: event.text }
            } else {
                yield { type: 'completed', text, ...(event.usage ? { usage: event.usage } : {}) }
                return
            }
        }
        // Gateway ended without a completion event.
        yield {
            type: 'failed',
            error: new TranslationError('STREAM_INTERRUPTED', 'The provider closed the stream before finishing.', { reason: 'stream-closed' }).toPublicError(),
        }
    } catch (error) {
        if (signal.aborted) {
            yield terminalForAbort(signal)
            return
        }
        if (isAbortError(error)) {
            yield { type: 'cancelled' }
            return
        }
        yield { type: 'failed', error: toPublicError(error) }
    }
}

function terminalForAbort(signal: AbortSignalLike): TranslationEvent {
    if (isTranslationError(signal.reason)) {
        return { type: 'failed', error: toPublicError(signal.reason) }
    }
    return { type: 'cancelled' }
}
