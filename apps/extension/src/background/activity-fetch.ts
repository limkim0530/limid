import type { FetchLike } from '@limid/provider-clients/shared'

/** Idle timer reset by headers and every body chunk. */
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000
export const DEFAULT_MAX_DURATION_MS = 600_000
/** Chrome stops an extension worker after 30 s without activity, and a pending fetch or an open port does not count. */
export const KEEP_ALIVE_INTERVAL_MS = 20_000

/**
 * Calls `onActivity` when headers arrive and on every body chunk; the returned
 * Response is otherwise equivalent. Provider clients read only `status`,
 * `headers`, `body` and `text()`, so `url` / `redirected` are not carried over.
 */
export function withActivity(fetch: FetchLike, onActivity: () => void): FetchLike {
    return async (input, init) => {
        const response = await fetch(input, init)
        onActivity()
        if (!response.body) return response
        const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                onActivity()
                controller.enqueue(chunk)
            },
        }))
        return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
    }
}
