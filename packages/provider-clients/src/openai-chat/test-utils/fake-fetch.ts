import type { FetchLike } from '../../fetch-like'

export function streamFromChunks(chunks: Uint8Array[], options: { delayMs?: number; signal?: AbortSignal } = {}): ReadableStream<Uint8Array> {
    let index = 0
    return new ReadableStream<Uint8Array>({
        start(controller) {
            // Mirror fetch: aborting the signal errors the body stream.
            options.signal?.addEventListener('abort', () => {
                try {
                    controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
                } catch {
                    // already closed
                }
            })
        },
        async pull(controller) {
            if (options.signal?.aborted) {
                controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
                return
            }
            if (index >= chunks.length) {
                controller.close()
                return
            }
            if (options.delayMs) {
                await new Promise((resolve) => setTimeout(resolve, options.delayMs))
            }
            const next = chunks[index]
            index += 1
            if (next) {
                controller.enqueue(next)
            }
        },
    })
}

export interface RecordedRequest {
    url: string
    method: string | undefined
    headers: Record<string, string>
    body: unknown
    signal: AbortSignal | null | undefined
}

export interface FakeFetch {
    fetch: FetchLike
    requests: RecordedRequest[]
}

export function fakeFetch(respond: (request: RecordedRequest) => Response | Promise<Response>): FakeFetch {
    const requests: RecordedRequest[] = []
    const fetch: FetchLike = async (input, init) => {
        const headers: Record<string, string> = {}
        const rawHeaders = init?.headers
        if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders) && !(rawHeaders instanceof Headers)) {
            Object.assign(headers, rawHeaders)
        }
        const request: RecordedRequest = {
            url: input.toString(),
            method: init?.method,
            headers,
            body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
            signal: init?.signal,
        }
        requests.push(request)
        if (init?.signal?.aborted) {
            throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        }
        return respond(request)
    }
    return { fetch, requests }
}

export function sseResponse(chunks: Uint8Array[], init: ResponseInit = {}, streamOptions: { delayMs?: number; signal?: AbortSignal } = {}): Response {
    return new Response(streamFromChunks(chunks, streamOptions), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        ...init,
    })
}
