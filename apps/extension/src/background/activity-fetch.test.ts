import { describe, expect, it, vi } from 'vitest'
import { withActivity } from './activity-fetch'

function chunkedResponse(chunks: string[], init: ResponseInit): Response {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
            controller.close()
        },
    })
    return new Response(body, init)
}

describe('withActivity', () => {
    it('fires once for the headers and once per body chunk, keeping status, headers and bytes', async () => {
        const onActivity = vi.fn()
        const fetch = withActivity(async () => chunkedResponse(['data: a\n\n', ': ping\n\n', 'data: b\n\n'], { status: 201, statusText: 'Created', headers: { 'content-type': 'text/event-stream', 'x-request-id': 'abc' } }), onActivity)
        const response = await fetch('https://api.example/v1')
        expect(onActivity).toHaveBeenCalledTimes(1)
        expect(response.status).toBe(201)
        expect(response.statusText).toBe('Created')
        expect(response.headers.get('content-type')).toBe('text/event-stream')
        expect(response.headers.get('x-request-id')).toBe('abc')
        expect(await response.text()).toBe('data: a\n\n: ping\n\ndata: b\n\n')
        expect(onActivity).toHaveBeenCalledTimes(4)
    })

    it('returns a body-less response unchanged after one activity tick', async () => {
        const original = new Response(null, { status: 204 })
        const onActivity = vi.fn()
        const response = await withActivity(async () => original, onActivity)('https://api.example/v1')
        expect(response).toBe(original)
        expect(onActivity).toHaveBeenCalledTimes(1)
    })

    it('passes the input and init through and never fires when fetch rejects', async () => {
        const inner = vi.fn(async () => { throw new TypeError('network') })
        const onActivity = vi.fn()
        const init = { method: 'POST' }
        await expect(withActivity(inner, onActivity)('https://api.example/v1', init)).rejects.toThrow('network')
        expect(inner).toHaveBeenCalledWith('https://api.example/v1', init)
        expect(onActivity).not.toHaveBeenCalled()
    })
})
