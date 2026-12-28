import type { ProviderModelsDraft } from '@limid/contracts/provider-models'
import { PROVIDER_MODELS_TOTAL_BYTES } from '@limid/contracts/provider-models'
import { describe, expect, it, vi } from 'vitest'
import { discoverProviderModels } from './discover'
import { buildProviderModelsRequest, modelListPageUrl, type ModelsFamily } from './requests'
import { parseModelListPage, readModelListBody } from './response'

const connection = (family: ModelsFamily = 'openai'): ProviderModelsDraft => ({
    protocol: family === 'openai' ? 'openai-chat' : family === 'anthropic' ? 'anthropic-messages' : 'gemini-generate-content',
    dialect: 'custom', baseUrl: 'https://example.com/gateway', apiKey: 'synthetic-key',
})
const json = (value: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json', ...headers } })
const signal = () => new AbortController().signal
const run = (fetch: Parameters<typeof discoverProviderModels>[1], family: ModelsFamily = 'openai') => discoverProviderModels(connection(family), fetch, { signal: signal() })

describe('fixed model list URL and existing dialect authentication', () => {
    const cases: { protocol: ProviderModelsDraft['protocol']; dialect: ProviderModelsDraft['dialect']; path: string; headers: Record<string, string> }[] = []
    for (const protocol of ['openai-chat', 'openai-responses'] as const) for (const dialect of ['standard', 'azure', 'custom'] as const) {
        cases.push({ protocol, dialect, path: '/gateway/models', headers: dialect === 'azure' ? { 'api-key': 'synthetic-key' } : { Authorization: 'Bearer synthetic-key' } })
    }
    for (const dialect of ['standard', 'custom', 'custom-bearer'] as const) cases.push({ protocol: 'anthropic-messages', dialect, path: '/gateway/v1/models', headers: { ...(dialect === 'custom-bearer' ? { Authorization: 'Bearer synthetic-key' } : { 'x-api-key': 'synthetic-key' }), 'anthropic-version': '2023-06-01' } })
    for (const dialect of ['standard', 'custom'] as const) cases.push({ protocol: 'gemini-generate-content', dialect, path: '/gateway/v1beta/models', headers: { 'x-goog-api-key': 'synthetic-key' } })
    it.each(cases)('$protocol / $dialect uses the exact existing authentication', ({ protocol, dialect, path, headers }) => {
        const request = buildProviderModelsRequest({ ...connection(), protocol, dialect })
        expect(request.url.toString()).toBe('https://example.com' + path)
        expect(request.headers).toEqual(headers)
        expect(request.originPattern).toBe('https://example.com/*')
        expect(request.dialect).toBe(dialect)
    })
    it.each([
        ['openai-chat', 'https://x.example/openai/v1/', 'https://x.example/openai/v1/models'],
        ['openai-responses', 'https://x.example/', 'https://x.example/models'],
        ['anthropic-messages', 'https://x.example/v1/', 'https://x.example/v1/models'],
        ['anthropic-messages', 'https://x.example/a/v1/', 'https://x.example/a/v1/models'],
        ['gemini-generate-content', 'https://x.example/v1', 'https://x.example/v1/models'],
        ['gemini-generate-content', 'https://x.example/a/v1beta', 'https://x.example/a/v1beta/models'],
        ['gemini-generate-content', 'http://127.0.0.1:1234', 'http://127.0.0.1:1234/v1beta/models'],
    ] as const)('keeps the user path for %s / %s', (protocol, baseUrl, expected) => {
        expect(buildProviderModelsRequest({ ...connection(), protocol, baseUrl }).url.toString()).toBe(expected)
    })
    it.each(['ftp://x.example', 'https://user:pass@x.example', 'https://x.example?key=private', 'https://x.example#x', 'http://public.example.com', 'http://[::1]'])('refuses constrained base URL %s', baseUrl => {
        expect(() => buildProviderModelsRequest({ ...connection(), baseUrl })).toThrow()
    })
    it('keeps all permitted empty-key variants and never supplies both authentication headers', () => {
        for (const entry of cases.filter(entry => entry.dialect !== 'standard')) {
            const headers = buildProviderModelsRequest({ ...connection(), protocol: entry.protocol, dialect: entry.dialect, apiKey: '' }).headers
            expect(headers).toEqual(entry.dialect === 'azure' ? { 'api-key': '' } : entry.protocol === 'anthropic-messages' ? { 'anthropic-version': '2023-06-01' } : {})
        }
    })
    it('encodes opaque pagination at a fixed path with a new URL per page', () => {
        const base = new URL('https://example.com/v1/models')
        const token = 'https://elsewhere.invalid/path?key=secret & 💡'
        const page = modelListPageUrl(base, 'gemini', token)
        expect(page.origin + page.pathname).toBe('https://example.com/v1/models')
        expect(page.searchParams.get('pageToken')).toBe(token)
        expect(page.searchParams.get('pageSize')).toBe('100')
        expect(base.search).toBe('')
        expect(modelListPageUrl(base, 'anthropic', token).searchParams.get('after_id')).toBe(token)
    })
})

describe('strict response families, bounds and atomic pagination', () => {
    it.each(['openai', 'anthropic', 'gemini'] as const)('retains exact case/Unicode order and strips capabilities for %s', async family => {
        const ids = ['A', 'a', '模型😀', 'models/nested', 'A']
        const rows = ids.map(id => family === 'gemini' ? { name: 'models/' + id, supportedGenerationMethods: [] } : { id, capability: 'ignored' })
        const fetch = vi.fn(async () => json(family === 'gemini' ? { models: rows } : { data: rows, has_more: false }))
        expect(await run(fetch, family)).toEqual({ modelIds: ids.slice(0, 4), truncated: false })
        expect(fetch).toHaveBeenCalledTimes(1)
    })
    it('issues only GET without a body or credentials and reports header/chunk activity', async () => {
        const fetch = vi.fn<Parameters<typeof discoverProviderModels>[1]>(async () => json({ data: [{ id: 'text' }, { id: 'embedding' }] }))
        const activity = vi.fn()
        const abort = signal()
        await discoverProviderModels(connection(), fetch, { signal: abort, onActivity: activity })
        expect(fetch.mock.calls[0]?.[1]).toEqual({ method: 'GET', headers: { Authorization: 'Bearer synthetic-key' }, signal: abort, credentials: 'omit', cache: 'no-store', redirect: 'manual' })
        expect(fetch.mock.calls[0]?.[1]).not.toHaveProperty('body')
        expect(activity.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
    it.each([['openai', { data: [] }], ['anthropic', { data: [], has_more: false, last_id: null }], ['gemini', {}], ['gemini', { models: [], nextPageToken: '' }]] as const)('accepts the defined empty response for %s', async (family, value) => {
        expect(await run(async () => json(value), family)).toEqual({ modelIds: [], truncated: false })
    })
    it.each([
        ['openai', {}], ['openai', { data: null }], ['openai', { data: [], has_more: 'false' }],
        ['anthropic', { data: [] }], ['anthropic', { data: [], has_more: true, last_id: 'next' }], ['anthropic', { data: [{ id: 'a' }], has_more: true }],
        ['anthropic', { data: [], has_more: false, last_id: 1 }],
        ['gemini', { models: null }], ['gemini', { models: [{ name: 'wrong/a' }] }], ['gemini', { data: [] }], ['gemini', { candidates: [] }], ['gemini', { nextPageToken: null }],
    ] as const)('rejects a wrong family or required field for %s: %j', (family, value) => {
        expect(() => parseModelListPage(value, family, 'standard')).toThrow()
    })
    it.each(['', ' space', 'space ', 'a\u0001', 'a\u0085', '\ud800', 'x'.repeat(201), null, 4])('rejects malformed rows throughout a page: %j', id => {
        expect(() => parseModelListPage({ data: [{ id: 'valid' }, { id }] }, 'openai', 'standard')).toThrow()
    })
    it.each(['openai', 'anthropic', 'gemini'] as const)('refuses even a 200 error object combined with legitimate %s rows', family => {
        const value = family === 'gemini' ? { models: [], error: null } : { data: [], has_more: false, error: { message: 'private' } }
        expect(() => parseModelListPage(value, family, 'standard')).toThrow()
    })
    it.each(['', 'x'.repeat(1025), '\ud800', 'a\n', 10])('rejects invalid cursors %j rather than following a URL', token => {
        expect(() => parseModelListPage({ data: [{ id: 'a' }], has_more: true, last_id: token }, 'anthropic', 'standard')).toThrow()
        if (token !== '') expect(() => parseModelListPage({ nextPageToken: token }, 'gemini', 'standard')).toThrow()
    })
    it('accepts 10000 valid rows, rejects row 10001 and validates bad rows beyond the returned prefix', async () => {
        expect(parseModelListPage({ data: Array.from({ length: 10000 }, () => ({ id: 'same' })) }, 'openai', 'standard').ids.length).toBe(10000)
        await expect(run(async () => json({ data: Array.from({ length: 10001 }, () => ({ id: 'same' })) }))).rejects.toMatchObject({ reason: 'models-response-invalid' })
        await expect(run(async () => json({ data: [...Array.from({ length: 1001 }, (_, index) => ({ id: `id-${index}` })), { id: ' invalid' }] }))).rejects.toMatchObject({ reason: 'models-response-invalid' })
    })
    it.each([1000, 1001])('returns the bounded prefix with the exact truncation flag at %s unique IDs', async count => {
        const modelIds = Array.from({ length: count }, (_, index) => `id-${index}`)
        expect(await run(async () => json({ data: modelIds.map(id => ({ id })) }))).toEqual({ modelIds: modelIds.slice(0, 1000), truncated: count > 1000 })
    })
    it('OpenAI reports declared pagination without guessing another request', async () => {
        const fetch = vi.fn(async () => json({ data: [{ id: 'a' }], has_more: true, next: 'https://elsewhere.invalid' }))
        expect(await run(fetch)).toEqual({ modelIds: ['a'], truncated: true })
        expect(fetch).toHaveBeenCalledTimes(1)
    })
    it.each(['anthropic', 'gemini'] as const)('deduplicates across real local cursor pages for %s', async family => {
        const fetch = vi.fn<Parameters<typeof discoverProviderModels>[1]>(async input => {
            const page = new URL(String(input)).searchParams.get(family === 'anthropic' ? 'after_id' : 'pageToken')
            const rows = page ? ['A', 'b'] : ['a', 'A']
            return json(family === 'anthropic' ? { data: rows.map(id => ({ id })), has_more: !page, last_id: page ? null : 'cursor & 一' } : { models: rows.map(id => ({ name: 'models/' + id })), ...(!page ? { nextPageToken: 'cursor & 一' } : {}) })
        })
        expect(await run(fetch, family)).toEqual({ modelIds: ['a', 'A', 'b'], truncated: false })
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(new URL(String(fetch.mock.calls[1]?.[0])).searchParams.get(family === 'anthropic' ? 'after_id' : 'pageToken')).toBe('cursor & 一')
    })
    it.each(['anthropic', 'gemini'] as const)('rejects repeated cursors and later failures with zero partial publication for %s', async family => {
        const page = family === 'anthropic' ? { data: [{ id: 'a' }], has_more: true, last_id: 'same' } : { models: [{ name: 'models/a' }], nextPageToken: 'same' }
        const fetch = vi.fn(async () => json(page))
        await expect(run(fetch, family)).rejects.toMatchObject({ reason: 'models-response-invalid' })
        expect(fetch).toHaveBeenCalledTimes(2)
        const fail = vi.fn().mockResolvedValueOnce(json(page)).mockResolvedValueOnce(new Response('private', { status: 401 }))
        await expect(run(fail, family)).rejects.toMatchObject({ code: 'AUTH_INVALID' })
        expect(fail).toHaveBeenCalledTimes(2)
    })
    it.each([false, true])('stops at page 20; final more flag %s is precise, including empty Gemini pages', async more => {
        let page = 0
        const fetch = vi.fn(async () => { page += 1; return json({ models: [], ...(page < 20 || more ? { nextPageToken: `page-${page}` } : {}) }) })
        expect(await run(fetch, 'gemini')).toEqual({ modelIds: [], truncated: more })
        expect(fetch).toHaveBeenCalledTimes(20)
    })
    it('fails the accumulated 4MiB budget rather than returning a byte-truncated list', async () => {
        let page = 0
        const fetch = vi.fn(async () => { page += 1; return json({ data: [{ id: `id-${page}` }], has_more: true, last_id: `page-${page}`, ignored: 'x'.repeat(900000) }) })
        await expect(run(fetch, 'anthropic')).rejects.toMatchObject({ reason: 'models-response-too-large' })
        expect(fetch).toHaveBeenCalledTimes(5)
    })
})

describe('Gemini custom list rules remain isolated from standard', () => {
    it.each(['standard', 'custom'] as const)('preserves the original prefixed branch for %s without recursive stripping', dialect => {
        expect(parseModelListPage({ models: ['models/a', 'models/models/nested', 'models/模型😀', 'models/inner space'].map(name => ({ name, supportedGenerationMethods: null })) }, 'gemini', dialect))
            .toEqual({ ids: ['a', 'models/nested', '模型😀', 'inner space'], truncated: false })
    })
    it.each([
        { models: [{ name: 'gemini-3.1-pro-preview' }] },
        { models: [{ name: 'models/a' }], nextPageToken: null },
        { models: [{ name: 'models/a' }], error: null },
        { models: [{ name: 'gemini-3.1-pro-preview', supportedGenerationMethods: null }], nextPageToken: null, error: null },
    ])('accepts the same response only for custom: %j', async body => {
        const fetch = vi.fn(async () => json(body))
        expect(await discoverProviderModels(connection('gemini'), fetch, { signal: signal() })).toEqual({ modelIds: [body.models[0]!.name.replace(/^models\//, '')], truncated: false })
        await expect(discoverProviderModels({ ...connection('gemini'), dialect: 'standard' }, fetch, { signal: signal() })).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'models-response-invalid' })
        expect(fetch).toHaveBeenCalledTimes(2) // One GET for each explicitly requested dialect.
    })
    it.each([undefined, false, true, 0, 1, [], {}, 'x'.repeat(1025), 'a\n', '\ud800'])('does not treat malformed or undefined token %j as null', token => {
        for (const dialect of ['standard', 'custom'] as const) expect(() => parseModelListPage({ models: [{ name: 'models/a' }], nextPageToken: token }, 'gemini', dialect)).toThrow()
    })
    it.each([undefined, false, 0, '', 'private-error', [], { code: 500, message: 'private-error' }])('rejects every non-null owned error, including falsy %j', error => {
        for (const dialect of ['standard', 'custom'] as const) expect(() => parseModelListPage({ models: [{ name: 'models/a' }], error }, 'gemini', dialect)).toThrow()
        for (const family of ['openai', 'anthropic'] as const) expect(() => parseModelListPage({ data: [], has_more: false, error: null }, family, 'custom')).toThrow()
    })
    it.each(['wrong/a', '/models/a', 'models/', '', ' space', 'space ', 'a\u0001', 'a\u0085', '\ud800', 'x'.repeat(201), null, 4])('still rejects invalid custom IDs throughout the page: %j', name => {
        expect(() => parseModelListPage({ models: [{ name: 'valid' }, { name }], error: null, nextPageToken: null }, 'gemini', 'custom')).toThrow()
    })
    it.each([{ models: null }, { models: [null] }, { data: [] }, { has_more: false }, { last_id: null }, { choices: [] }, { candidates: [] }])('null error does not rescue invalid rows or another family: %j', fields => {
        expect(() => parseModelListPage({ ...fields, error: null }, 'gemini', 'custom')).toThrow()
    })
    it('retains defined empty and empty-string terminal semantics without metadata inference', () => {
        for (const dialect of ['standard', 'custom'] as const) {
            expect(parseModelListPage({ metadata: null }, 'gemini', dialect)).toEqual({ ids: [], truncated: false })
            expect(parseModelListPage({ models: [], nextPageToken: '' }, 'gemini', dialect)).toEqual({ ids: [], truncated: false })
        }
        expect(parseModelListPage({ error: null, nextPageToken: null }, 'gemini', 'custom')).toEqual({ ids: [], truncated: false })
        expect(parseModelListPage({ models: [{ name: 'x'.repeat(200) }], nextPageToken: null }, 'gemini', 'custom').ids).toEqual(['x'.repeat(200)])
    })
    it('passes the custom dialect on every page and strips one prefix before exact deduplication', async () => {
        const token = 'https://elsewhere.invalid/path?key=secret & 💡'
        const first = ['a', 'models/a', 'Case', 'case', 'é', 'e\u0301', 'inner space', '模型😀', 'models/models/nested']
        const fetch = vi.fn<Parameters<typeof discoverProviderModels>[1]>(async input => {
            const page = new URL(String(input)).searchParams.get('pageToken')
            return json({ models: (page === null ? first : ['models/a', 'b']).map(name => ({ name, supportedGenerationMethods: null, capabilities: { ignored: true } })), nextPageToken: page === null ? token : null, error: null })
        })
        expect(await run(fetch, 'gemini')).toEqual({ modelIds: ['a', 'Case', 'case', 'é', 'e\u0301', 'inner space', '模型😀', 'models/nested', 'b'], truncated: false })
        expect(fetch).toHaveBeenCalledTimes(2)
        const urls = fetch.mock.calls.map(([input]) => new URL(String(input)))
        expect(urls[1]!.origin + urls[1]!.pathname).toBe(urls[0]!.origin + urls[0]!.pathname)
        expect(urls[1]?.searchParams.get('pageToken')).toBe(token)
        expect(urls[1]?.searchParams.get('pageSize')).toBe('100')
        expect([...urls[1]!.searchParams.keys()]).toEqual(['pageSize', 'pageToken'])
    })
    it.each([{ models: [{ name: 'wrong/a' }] }, { models: null }, { models: [{ name: 'b' }], error: { message: 'private-error' } }])('publishes nothing after a malformed later custom page: %j', second => {
        const fetch = vi.fn().mockResolvedValueOnce(json({ models: [{ name: 'first' }], nextPageToken: 'next' })).mockResolvedValueOnce(json({ ...second, nextPageToken: null }))
        return expect(run(fetch, 'gemini')).rejects.toMatchObject({ reason: 'models-response-invalid' })
    })
    it('validates all custom rows even beyond the capacity-limited prefix', async () => {
        expect(parseModelListPage({ models: Array.from({ length: 10000 }, () => ({ name: 'same' })), nextPageToken: null }, 'gemini', 'custom').ids).toHaveLength(10000)
        await expect(run(async () => json({ models: Array.from({ length: 10001 }, () => ({ name: 'same' })), nextPageToken: null }), 'gemini')).rejects.toMatchObject({ reason: 'models-response-invalid' })
        await expect(run(async () => json({ models: [...Array.from({ length: 1001 }, (_, index) => ({ name: `id-${index}` })), { name: 'wrong/a' }], nextPageToken: null }), 'gemini')).rejects.toMatchObject({ reason: 'models-response-invalid' })
    })
    it.each([[1000, null, false], [1001, null, true], [1000, 'next', true]] as const)('keeps the exact custom truncation boundary at %s IDs with token %j', async (count, token, truncated) => {
        const ids = Array.from({ length: count }, (_, index) => `id-${index}`)
        const fetch = vi.fn(async () => json({ models: ids.map(name => ({ name })), nextPageToken: token, error: null }))
        expect(await run(fetch, 'gemini')).toEqual({ modelIds: ids.slice(0, 1000), truncated })
        expect(fetch).toHaveBeenCalledTimes(1)
    })
    it.each([false, true])('uses exact null as a terminal page-20 value, more %s', async more => {
        let page = 0
        const fetch = vi.fn(async () => { page += 1; return json({ models: [], error: null, nextPageToken: page < 20 || more ? `page-${page}` : null }) })
        expect(await run(fetch, 'gemini')).toEqual({ modelIds: [], truncated: more })
        expect(fetch).toHaveBeenCalledTimes(20)
    })
    it('retires a custom attempt while reading page two and never returns its first IDs', async () => {
        const controller = new AbortController(), cancel = vi.fn()
        const body = new ReadableStream<Uint8Array>({ cancel })
        const fetch = vi.fn().mockResolvedValueOnce(json({ models: [{ name: 'first' }], nextPageToken: 'next' })).mockResolvedValueOnce(new Response(body))
        const pending = discoverProviderModels(connection('gemini'), fetch, { signal: controller.signal })
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
        controller.abort()
        await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
        expect(cancel).toHaveBeenCalledTimes(1); expect(body.locked).toBe(false)
    })
})

describe('bounded byte reader and safe HTTP failures', () => {
    it('reads one page as large as the whole budget, releases its reader and ignores an understated length', async () => {
        const prefix = JSON.stringify({ data: [], ignored: '' })
        const text = JSON.stringify({ data: [], ignored: 'x'.repeat(PROVIDER_MODELS_TOTAL_BYTES - prefix.length) })
        const response = new Response(text, { headers: { 'content-length': '1' } })
        const budget = { used: 0 }
        expect(await readModelListBody(response, budget, signal(), () => undefined)).toHaveProperty('data', [])
        expect(budget.used).toBe(PROVIDER_MODELS_TOTAL_BYTES)
        expect(response.body?.locked).toBe(false)
    })
    it.each([false, true])('rejects over-budget bodies with %s declared length and cancels/releases the reader', async declared => {
        const cancelled = vi.fn()
        const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(PROVIDER_MODELS_TOTAL_BYTES + 1)) }, cancel: cancelled })
        const response = new Response(body, { headers: declared ? { 'content-length': String(PROVIDER_MODELS_TOTAL_BYTES + 1) } : { 'content-length': '1' } })
        await expect(readModelListBody(response, { used: 0 }, signal(), () => undefined)).rejects.toMatchObject({ reason: 'models-response-too-large' })
        expect(cancelled).toHaveBeenCalledTimes(1)
        expect(body.locked).toBe(false)
    })
    it('counts what earlier pages used', async () => {
        await expect(readModelListBody(new Response('{"data":[]}'), { used: PROVIDER_MODELS_TOTAL_BYTES - 1 }, signal(), () => undefined)).rejects.toMatchObject({ reason: 'models-response-too-large' })
    })
    it('decodes split multibyte UTF-8 but refuses malformed bytes, JSON, HTML and a missing body', async () => {
        const encoded = new TextEncoder().encode('{"data":[{"id":"一😀"}]}')
        const response = new Response(new ReadableStream({ start(controller) { for (const byte of encoded) controller.enqueue(new Uint8Array([byte])); controller.close() } }))
        expect(await readModelListBody(response, { used: 0 }, signal(), () => undefined)).toEqual({ data: [{ id: '一😀' }] })
        for (const response of [new Response(new Uint8Array([0xff])), new Response('{'), new Response('<html>private'), new Response(null)]) {
            await expect(readModelListBody(response, { used: 0 }, signal(), () => undefined)).rejects.toMatchObject({ reason: 'models-response-invalid' })
        }
    })
    it('abort interrupts a pending read and releases its lock without forwarding its arbitrary reason', async () => {
        const controller = new AbortController()
        const cancel = vi.fn()
        const body = new ReadableStream<Uint8Array>({ cancel })
        const response = new Response(body)
        const pending = readModelListBody(response, { used: 0 }, controller.signal, () => undefined)
        controller.abort(new Error('private key'))
        await expect(pending).rejects.toMatchObject({ code: 'CANCELLED', reason: 'models-cancelled' })
        expect(cancel).toHaveBeenCalledTimes(1)
        expect(body.locked).toBe(false)
    })
    it.each([[301, 'CONFIG_INVALID', 'models-redirect-blocked'], [401, 'AUTH_INVALID', 'models-auth-invalid'], [403, 'AUTH_INVALID', 'models-auth-invalid'], [404, 'CONFIG_INVALID', 'models-list-unavailable'], [405, 'CONFIG_INVALID', 'models-list-unavailable'], [429, 'RATE_LIMITED', 'models-rate-limited'], [503, 'PROVIDER_UNAVAILABLE', 'models-provider-unavailable'], [204, 'CONFIG_INVALID', 'models-request-rejected'], [418, 'CONFIG_INVALID', 'models-request-rejected']] as const)('maps status %s without reading free-form response text', async (status, code, reason) => {
        const fetch = vi.fn(async () => new Response(status === 204 ? null : 'synthetic-private-key-and-body', { status }))
        await expect(run(fetch)).rejects.toMatchObject({ code, reason })
        try { await run(fetch) } catch (error) { expect(String(error)).not.toContain('synthetic-private') }
        expect(fetch).toHaveBeenCalledTimes(2) // Two explicit attempts; each issued exactly one GET.
    })
    it.each(['86401', 'Infinity', '1e100', 'invalid'])('does not expose unbounded Retry-After %s', async value => {
        await expect(run(async () => new Response('private', { status: 429, headers: { 'retry-after': value } }))).rejects.toMatchObject({ retryAfter: undefined })
    })
    it.each(['0', '1.1', '86400'])('accepts bounded Retry-After %s without automatically retrying', async value => {
        const fetch = vi.fn(async () => new Response('private', { status: 429, headers: { 'retry-after': value } }))
        await expect(run(fetch)).rejects.toMatchObject({ retryAfter: Math.ceil(Number(value)) })
        expect(fetch).toHaveBeenCalledTimes(1)
    })
    it('uses a fixed network error and does not fetch after an already-aborted attempt', async () => {
        await expect(run(async () => { throw new Error('private-url-key') })).rejects.toMatchObject({ code: 'NETWORK_FAILED', reason: 'models-network-failed' })
        const controller = new AbortController(); controller.abort()
        const fetch = vi.fn()
        await expect(discoverProviderModels(connection(), fetch, { signal: controller.signal })).rejects.toMatchObject({ code: 'CANCELLED' })
        expect(fetch).not.toHaveBeenCalled()
    })
})
