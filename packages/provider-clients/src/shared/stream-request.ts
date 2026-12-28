import { type AbortSignalLike, type ChatEvent, isAbortError, TranslationError } from '@limid/core'
import type { FetchLike, JsonObject } from '../fetch-like'
import { endpointMismatchError, looksLikeHtml } from './http-errors'

export interface StreamRequestOptions {
    fetch: FetchLike
    url: URL
    /** Protocol/dialect headers; content type and accept are added here. */
    headers: Record<string, string>
    body: JsonObject
    signal: AbortSignalLike
    /** Maps a non-2xx response to a stable error. Never sees the stream. */
    mapError: (status: number, bodyText: string, headers: Headers) => TranslationError
    /** Protocol-specific frame parser over the raw body. */
    parse: (body: ReadableStream<Uint8Array>) => AsyncIterable<ChatEvent>
    /** Called once when the parser reports that the provider hit its output limit. */
    onTruncated?: (() => void) | undefined
}

/**
 * The part of a streaming request that is identical for every protocol:
 * POST JSON, map non-2xx responses, guard against empty bodies, and make sure
 * nothing is emitted after cancellation. Protocol clients only supply the
 * endpoint, headers, compiled body, error hint reader and frame parser.
 */
export async function* streamRequest(options: StreamRequestOptions): AsyncGenerator<ChatEvent, void, undefined> {
    let response: Response
    try {
        response = await options.fetch(options.url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
                ...options.headers,
            },
            body: JSON.stringify(options.body),
            signal: options.signal as AbortSignal,
        })
    } catch (error) {
        // A refusal by the caller's own fetch already says why.
        if (isAbortError(error) || error instanceof TranslationError) {
            throw error
        }
        throw new TranslationError('NETWORK_FAILED', 'Could not reach the provider. Check your connection and permissions.', { cause: error })
    }

    if (!response.ok) {
        const text = await safeReadText(response)
        throw options.mapError(response.status, text, response.headers)
    }
    if (!response.body) {
        throw new TranslationError('STREAM_INTERRUPTED', 'The provider returned an empty response body.', { reason: 'empty-body' })
    }
    // A 2xx web page (a proxy's landing page, a captive portal) is not a stream.
    if (looksLikeHtml(response.headers, '')) {
        throw endpointMismatchError(response.status, 'html')
    }
    const body = await peekForHtml(response.body, response.status)

    try {
        for await (const event of options.parse(body)) {
            if (options.signal.aborted) {
                // Safety net: fetch normally errors the body on abort, but a
                // compatible runtime may not. Never emit after cancellation.
                throw abortError()
            }
            if (event.type === 'completed' && event.truncated) {
                options.onTruncated?.()
            }
            yield event
        }
    } catch (error) {
        if (isAbortError(error) || error instanceof TranslationError) {
            throw error
        }
        throw new TranslationError('STREAM_INTERRUPTED', 'The connection to the provider was interrupted.', { cause: error })
    }
}

/**
 * Read the first chunk to reject HTML bodies served without an HTML content
 * type, then hand the parser a stream that replays that chunk. Cancellation
 * still propagates: reading from the returned stream reads the original.
 */
async function peekForHtml(body: ReadableStream<Uint8Array>, status: number): Promise<ReadableStream<Uint8Array>> {
    const reader = body.getReader()
    let first: ReadableStreamReadResult<Uint8Array>
    try {
        first = await reader.read()
    } catch (error) {
        reader.releaseLock()
        throw error
    }
    if (!first.done && looksLikeHtml(undefined, new TextDecoder().decode(first.value.subarray(0, 64)))) {
        await reader.cancel().catch(() => undefined)
        throw endpointMismatchError(status, 'html')
    }
    return new ReadableStream<Uint8Array>({
        start(controller) {
            if (first.done) {
                controller.close()
                return
            }
            controller.enqueue(first.value)
        },
        async pull(controller) {
            const next = await reader.read()
            if (next.done) controller.close()
            else controller.enqueue(next.value)
        },
        async cancel(reason) {
            await reader.cancel(reason)
        },
    })
}

async function safeReadText(response: Response): Promise<string> {
    try {
        return await response.text()
    } catch {
        return ''
    }
}

function abortError(): Error {
    const error = new Error('The operation was aborted.')
    error.name = 'AbortError'
    return error
}
