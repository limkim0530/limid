import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryWebdav } from '../../test-utils/webdav'
import { createWebdavFolder, WEBDAV_IDLE_TIMEOUT_MS, type WebdavFolderOptions } from './webdav-folder'

const URL_BASE = 'https://cloud.example/dav'
function setup(overrides: Partial<WebdavFolderOptions> = {}) {
    const server = new MemoryWebdav()
    const folder = createWebdavFolder({ fetch: server.fetch, url: URL_BASE, username: 'user', password: 'secret', maxBytes: 1000, ...overrides })
    return { server, folder }
}
const answering = (reply: () => Response | Promise<Response>) => createWebdavFolder({ fetch: () => Promise.resolve(reply()), url: URL_BASE, username: 'user', password: 'secret', maxBytes: 1000 })
afterEach(() => { vi.useRealTimers() })

describe('createWebdavFolder', () => {
    it('sends only the login it was given: no cookies, no redirects, no cache', async () => {
        const fetch = vi.fn(async (_url: string | URL, _init?: RequestInit) => new Response(null, { status: 201 }))
        const options = { fetch, url: URL_BASE + '/', password: 'pä:ss', maxBytes: 1000 }
        await createWebdavFolder({ ...options, username: 'jürgen' }).prepare()
        const [url, init] = fetch.mock.calls[0]!
        expect(url).toBe('https://cloud.example/dav/limid/')
        expect(init).toMatchObject({ method: 'MKCOL', credentials: 'omit', redirect: 'manual', cache: 'no-store', headers: { Authorization: `Basic ${Buffer.from('jürgen:pä:ss', 'utf8').toString('base64')}` } })
        await createWebdavFolder({ ...options, username: '', password: '' }).prepare()
        expect(new Headers(fetch.mock.calls[1]![1]!.headers).has('authorization')).toBe(false)
        // Some servers take a token as the password alone.
        await createWebdavFolder({ ...options, username: '', password: 'token' }).prepare()
        expect(new Headers(fetch.mock.calls[2]![1]!.headers).get('authorization')).toBe(`Basic ${btoa(':token')}`)
    })

    it('creates the folder once and accepts it when it is there', async () => {
        const { server, folder } = setup()
        await folder.prepare()
        await folder.prepare()
        expect(server.folders.has('/dav/limid/')).toBe(true)
    })

    it('reads what it wrote, and nothing for a missing file or folder', async () => {
        const { server, folder } = setup()
        expect(await folder.read('a.json')).toBeUndefined()
        // The folder may be removed by hand while connected.
        expect(await folder.write('a.json', '{"词":1}', undefined)).toEqual({ written: true, etag: '"1"' })
        expect(server.requests.map(({ method }) => method)).toEqual(['GET', 'PUT', 'MKCOL', 'PUT'])
        expect(await folder.read('a.json')).toEqual({ text: '{"词":1}', etag: '"1"' })
        server.before = ({ method }) => method === 'GET' ? { status: 409 } : undefined
        expect(await folder.read('a.json')).toBeUndefined()
    })

    it.each([
        // ETags, as downloaded, after an upload, requests of an upload
        ['strong', '"1"', '"2"', ['PUT']], ['weakened', 'W/"1"', '"2"', ['PUT']], ['suffixed', '"1-gzip"', '"2"', ['PUT']],
        ['weak', 'W/"1"', 'W/"2"', ['PUT', 'GET', 'PUT']], ['refused', '"1"', '"2"', ['PUT', 'GET', 'PUT']], ['none', undefined, undefined, ['GET', 'PUT']],
    ] as const)('replaces a file only while it is unchanged (%s ETags)', async (etags, downloaded, uploaded, requests) => {
        const { server, folder } = setup()
        server.etags = etags
        server.put('a.json', '1')
        const first = await folder.read('a.json')
        expect(first).toEqual({ text: '1', ...(downloaded ? { etag: downloaded } : {}) })
        server.requests.length = 0
        expect(await folder.write('a.json', '2', first)).toEqual({ written: true, ...(uploaded ? { etag: uploaded } : {}) })
        expect(server.requests.map(({ method }) => method)).toEqual(requests)
        // Another device got in between.
        const second = await folder.read('a.json')
        server.put('a.json', '3')
        const result = await folder.write('a.json', '4', second)
        expect(result).toMatchObject({ written: false, current: { text: '3' } })
        expect(server.files.get('/dav/limid/a.json')?.text).toBe('3')
    })

    it('does not overwrite a file another device has just created', async () => {
        const { server, folder } = setup()
        server.put('a.json', '1')
        expect(await folder.write('a.json', '2', undefined)).toMatchObject({ written: false, current: { text: '1' } })
        // A server that cannot check the condition for a new file.
        server.files.clear()
        server.before = ({ headers }) => headers['if-none-match'] ? { status: 412 } : undefined
        expect(await folder.write('a.json', '2', undefined)).toMatchObject({ written: true })
    })

    it('sends a weak ETag back as it is when it asks for changes', async () => {
        const { server, folder } = setup()
        server.etags = 'weakened'
        server.put('a.json', '1')
        const etag = (await folder.read('a.json'))?.etag ?? ''
        expect(await folder.readUnless(etag, 'a.json')).toBe('unchanged')
        expect(server.requests.at(-1)?.headers['if-none-match']).toBe('W/"1"')
        server.put('a.json', '2')
        expect(await folder.readUnless(etag, 'a.json')).toEqual({ text: '2', etag: 'W/"2"' })
    })

    it.each(['strong', 'none'] as const)('waits for a file another device is uploading, and takes in what it wrote (%s ETags)', async (etags) => {
        vi.useFakeTimers()
        const { server, folder } = setup()
        server.etags = etags
        server.put('a.json', '1')
        const first = await folder.read('a.json')
        let locked = 2
        server.before = ({ method }) => method === 'PUT' && locked-- > 0 ? { status: 423 } : undefined
        const writing = folder.write('a.json', '2', first)
        await vi.advanceTimersByTimeAsync(3000)
        expect(await writing).toMatchObject({ written: true })
        expect(server.files.get('/dav/limid/a.json')?.text).toBe('2')

        const second = await folder.read('a.json')
        server.before = ({ method }) => method === 'PUT' ? { status: 423 } : undefined
        const late = folder.write('a.json', '4', second)
        await vi.advanceTimersByTimeAsync(500)
        server.put('a.json', '3')
        await vi.advanceTimersByTimeAsync(500)
        expect(await late).toMatchObject({ written: false, current: { text: '3' } })
    })

    it('gives up on a file that stays locked', async () => {
        vi.useFakeTimers()
        const { server, folder } = setup()
        server.before = ({ method }) => method === 'PUT' ? { status: 423 } : undefined
        const writing = expect(folder.write('a.json', '1', undefined)).rejects.toMatchObject({ reason: 'sync-contended' })
        await vi.advanceTimersByTimeAsync(7000)
        await writing
        expect(server.requests.filter(({ method }) => method === 'PUT')).toHaveLength(4)
    })

    it('transfers a known file again only after it changed', async () => {
        const { server, folder } = setup()
        server.put('a.json', '1')
        expect(await folder.readUnless('"1"', 'a.json')).toBe('unchanged')
        server.put('a.json', '2')
        expect(await folder.readUnless('"1"', 'a.json')).toEqual({ text: '2', etag: '"2"' })
        server.files.clear()
        expect(await folder.readUnless('"2"', 'a.json')).toBeUndefined()
        expect(server.requests.map(({ headers }) => headers['if-none-match'])).toEqual(['"1"', '"1"', '"2"'])
        // Nobody asked for a comparison, so this is no answer.
        await expect(answering(() => new Response(null, { status: 304 })).read('a.json')).rejects.toMatchObject({ reason: 'sync-redirect' })
    })

    it.each([
        [401, 'sync-auth'], [403, 'sync-auth'], [302, 'sync-redirect'], [404, 'sync-not-webdav'], [400, 'sync-not-webdav'], [501, 'sync-not-webdav'],
        [423, 'sync-busy'], [429, 'sync-busy'], [413, 'sync-full'], [507, 'sync-full'], [500, 'sync-server'], [503, 'sync-server'], [409, 'sync-no-folder'],
    ])('explains a refused request (%i)', async (status, reason) => {
        await expect(answering(() => new Response(null, { status })).prepare()).rejects.toMatchObject({ reason })
    })

    it('recognises a redirect the browser hides', async () => {
        const hidden = Object.defineProperties(new Response(), { type: { value: 'opaqueredirect' }, status: { value: 0 }, ok: { value: false } })
        await expect(answering(() => hidden).prepare()).rejects.toMatchObject({ reason: 'sync-redirect' })
    })

    it('refuses web pages, and files over the limit in both directions', async () => {
        const { server, folder } = setup()
        await expect(answering(() => new Response('\n<!doctype html>')).read('a.json')).rejects.toMatchObject({ reason: 'sync-not-webdav' })
        server.put('a.json', 'x'.repeat(1001))
        await expect(folder.read('a.json')).rejects.toMatchObject({ reason: 'sync-too-large' })
        server.requests.length = 0
        await expect(folder.write('a.json', '词'.repeat(334), undefined)).rejects.toMatchObject({ reason: 'sync-too-large' })
        expect(server.requests).toEqual([])
    })

    it('tells an unreachable server from one that stops answering', async () => {
        await expect(answering(() => Promise.reject(new TypeError('Failed to fetch'))).prepare()).rejects.toMatchObject({ reason: 'sync-offline', code: 'NETWORK_FAILED' })
        vi.useFakeTimers()
        const { server, folder } = setup()
        server.before = () => new Promise(() => undefined)
        const waiting = expect(folder.prepare()).rejects.toMatchObject({ reason: 'sync-timeout', code: 'REQUEST_TIMEOUT' })
        await vi.advanceTimersByTimeAsync(WEBDAV_IDLE_TIMEOUT_MS)
        await waiting
    })

    it('gives an upload time for its bytes, not its characters', async () => {
        vi.useFakeTimers()
        const { server, folder } = setup({ maxBytes: 10_000_000 })
        server.before = () => new Promise(() => undefined)
        let failed = false
        // 3 MB at 50 KB per second: one minute more.
        const writing = folder.write('a.json', '词'.repeat(1_000_000), undefined).catch((cause: unknown) => { failed = true; return cause })
        await vi.advanceTimersByTimeAsync(WEBDAV_IDLE_TIMEOUT_MS + 59_999)
        expect(failed).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(await writing).toMatchObject({ reason: 'sync-timeout' })
    })

    it('waits as long as data keeps arriving', async () => {
        vi.useFakeTimers()
        let controller!: ReadableStreamDefaultController<Uint8Array>
        const folder = answering(() => new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value } })))
        const reading = folder.read('a.json')
        for (const part of ['{"a"', ':1', '}']) {
            await vi.advanceTimersByTimeAsync(WEBDAV_IDLE_TIMEOUT_MS - 1)
            controller.enqueue(new TextEncoder().encode(part))
        }
        await vi.advanceTimersByTimeAsync(0)
        controller.close()
        expect(await reading).toEqual({ text: '{"a":1}' })
    })
})
