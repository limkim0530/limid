import { describe, expect, it } from 'vitest'
import { fetchModelsDev } from './fetch-models-dev'

const now = () => new Date('2026-09-19T08:00:00.000Z')

function fakeFetch(respond: (input: string, init: RequestInit | undefined) => Response) {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetch = (async (input: string | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return respond(String(input), init)
    }) as typeof globalThis.fetch
    return { fetch, calls }
}

describe('fetchModelsDev', () => {
    it('downloads JSON from models.dev with the last ETag and returns the new ETag and fetch time', async () => {
        const { fetch, calls } = fakeFetch(() => new Response(JSON.stringify({ openai: { models: {} } }), { status: 200, headers: { etag: '"v2"', 'content-type': 'application/json' } }))
        const result = await fetchModelsDev({ etag: '"v1"', fetch, now })
        expect(result).toEqual({ status: 'fetched', json: { openai: { models: {} } }, etag: '"v2"', fetchedAt: '2026-09-19T08:00:00.000Z' })
        expect(calls[0]?.url).toBe('https://models.dev/api.json')
        const headers = calls[0]?.init?.headers as Record<string, string>
        expect(headers['if-none-match']).toBe('"v1"')
        expect(calls[0]?.init?.credentials).toBe('omit')
    })

    it('reports 304 as unchanged and never reads a body', async () => {
        const { fetch, calls } = fakeFetch(() => new Response(null, { status: 304 }))
        expect(await fetchModelsDev({ etag: '"v1"', fetch, now })).toEqual({ status: 'unchanged' })
        expect(calls).toHaveLength(1)
        const first = fakeFetch(() => new Response('{}', { status: 200 }))
        await fetchModelsDev({ fetch: first.fetch, now })
        expect((first.calls[0]?.init?.headers as Record<string, string>)['if-none-match']).toBeUndefined()
    })

    it('maps network failures and HTTP errors to NETWORK_FAILED and non-JSON to catalog-invalid', async () => {
        await expect(fetchModelsDev({ fetch: () => Promise.reject(new TypeError('offline')), now })).rejects.toMatchObject({ code: 'NETWORK_FAILED' })
        await expect(fetchModelsDev({ fetch: fakeFetch(() => new Response('nope', { status: 503 })).fetch, now })).rejects.toMatchObject({ code: 'NETWORK_FAILED', status: 503 })
        await expect(fetchModelsDev({ fetch: fakeFetch(() => new Response('<html>', { status: 200 })).fetch, now })).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'catalog-invalid' })
    })

    it('honours a custom URL (e2e seam) and an abort signal', async () => {
        const { fetch, calls } = fakeFetch(() => new Response('{}', { status: 200 }))
        await fetchModelsDev({ fetch, now, url: 'http://127.0.0.1:1/models-dev/api.json' })
        expect(calls[0]?.url).toBe('http://127.0.0.1:1/models-dev/api.json')
        const aborted = (() => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))) as typeof globalThis.fetch
        await expect(fetchModelsDev({ fetch: aborted, now })).rejects.toMatchObject({ code: 'CANCELLED' })
    })
})
