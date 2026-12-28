import type { RemoteCatalogSnapshot } from '@limid/contracts'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CatalogClient } from '../../platform/chrome/runtime/catalog-client'
import { RequestError } from '../../platform/chrome/runtime/request-error'
import { TEST_CATALOG } from '../../test-utils/fakes'
import { useCatalog, type CatalogState, type UseCatalogOptions, type UseCatalogScope } from './use-catalog'

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
const fresh: RemoteCatalogSnapshot = { ...TEST_CATALOG, etag: '"current"' }
const MODELS_DEV_JSON = { zhipuai: { models: { 'glm-5.3': {
    id: 'glm-5.3', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
    temperature: true, modalities: { output: ['text'] }, limit: { output: 131072 },
} } } }
const fetched = () => new Response(JSON.stringify(MODELS_DEV_JSON), { status: 200, headers: { etag: '"download"' } })
const unchanged = () => new Response(null, { status: 304 })
let root: Root
let element: HTMLDivElement
let catalog: CatalogState
let client: CatalogClient
let scope: UseCatalogScope | undefined
let mounted: boolean

function Harness({ source = client, options = {} }: { source?: CatalogClient; options?: UseCatalogOptions }) {
    catalog = useCatalog(source, options, scope)
    return null
}
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    mounted = true
    scope = undefined
    client = { load: vi.fn(async () => TEST_CATALOG), save: vi.fn<CatalogClient['save']>(async value => value), clear: vi.fn(async () => undefined) }
})
afterEach(async () => {
    if (mounted) await act(async () => { root.unmount() })
    element.remove()
})
const render = async (options: UseCatalogOptions = {}, source = client) => {
    await act(async () => { root.render(<Harness source={source} options={options} />) })
}
const unmount = async () => { await act(async () => { root.unmount() }); mounted = false }

function settingsScope() {
    const state = { ready: true, busy: false, alive: true, visit: 0 as number | undefined, lifecycle: {} }
    const owner: UseCatalogScope['owner'] = {
        current: () => state.alive,
        busy: () => state.busy,
        captureLifecycle: () => { const captured = state.lifecycle; return { current: () => state.alive && state.lifecycle === captured } },
    }
    scope = { owner, canStart: () => state.ready, getVisit: () => state.visit }
    return state
}

describe('catalog cache ownership', () => {
    it.each([true, false])('rejects the first StrictMode lifecycle load after a current load (%s)', async success => {
        const old = deferred<RemoteCatalogSnapshot | undefined>(), current = deferred<RemoteCatalogSnapshot | undefined>()
        client.load = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        await act(async () => { root.render(<StrictMode><Harness /></StrictMode>) })
        expect(catalog).toMatchObject({ loaded: false, busy: false })
        expect(catalog.snapshot).toBeUndefined()
        await act(async () => { current.resolve(fresh) })
        await act(async () => { if (success) old.resolve(TEST_CATALOG); else old.reject(new Error('obsolete read')) })
        expect(catalog.snapshot).toEqual(fresh)
        expect(catalog.failure).toBeUndefined()
        expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(2)
    })

    it('rejects direct refresh and clear while the initial cache is unknown', async () => {
        const load = deferred<RemoteCatalogSnapshot | undefined>()
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 304 }))
        client.load = vi.fn(() => load.promise)
        await act(async () => { root.render(<Harness options={{ fetch }} />) })
        await act(async () => { await catalog.refresh(); await catalog.clear() })
        expect(fetch).not.toHaveBeenCalled()
        expect(vi.spyOn(client, 'clear')).not.toHaveBeenCalled()
        expect(catalog).toMatchObject({ loaded: false, busy: false })
        await act(async () => { load.resolve(TEST_CATALOG) })
    })

    it.each([true, false])('cannot revive an old client load or DOM operation after replacement (%s)', async success => {
        const old = deferred<RemoteCatalogSnapshot | undefined>(), current = deferred<RemoteCatalogSnapshot | undefined>()
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(unchanged())
        client.load = vi.fn(() => old.promise)
        await render({ fetch })
        const staleRefresh = catalog.refresh, staleClear = catalog.clear
        const replacement: CatalogClient = { load: vi.fn(() => current.promise), save: vi.fn(), clear: vi.fn() }
        await render({ fetch }, replacement)
        expect(catalog.snapshot).toBeUndefined()
        expect(catalog.loaded).toBe(false)
        await act(async () => { if (success) old.resolve(TEST_CATALOG); else old.reject(new Error('old source')) })
        expect(catalog.failure).toBeUndefined()
        expect(catalog.loaded).toBe(false)
        await act(async () => { current.resolve(fresh); await staleRefresh(); await staleClear() })
        expect(catalog.snapshot).toEqual(fresh)
        expect(fetch).not.toHaveBeenCalled()
        expect(vi.spyOn(client, 'clear')).not.toHaveBeenCalled()
        expect(vi.spyOn(replacement, 'load')).toHaveBeenCalledTimes(1)
    })

    it.each([true, false])('a current refresh cannot be overwritten by a late StrictMode initial read (%s)', async success => {
        const old = deferred<RemoteCatalogSnapshot | undefined>()
        client.load = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(TEST_CATALOG)
        client.save = vi.fn(async () => fresh)
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(fetched())
        await act(async () => { root.render(<StrictMode><Harness options={{ fetch }} /></StrictMode>) })
        await act(async () => { await catalog.refresh() })
        await act(async () => { if (success) old.resolve(TEST_CATALOG); else old.reject(new Error('old initialization')) })
        expect(catalog.snapshot).toEqual(fresh)
        expect(catalog.notice).toBe('catalog.updated')
        expect(catalog.failure).toBeUndefined()
        expect(vi.spyOn(client, 'save')).toHaveBeenCalledTimes(1)
    })

    it.each([true, false])('keeps the confirmed cache during rereads and adopts only the latest result (%s)', async success => {
        const old = deferred<RemoteCatalogSnapshot | undefined>(), current = deferred<RemoteCatalogSnapshot | undefined>()
        const failure = new RequestError({ code: 'UNKNOWN', message: 'Current read failed.', retryable: true })
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(unchanged())
        client.load = vi.fn().mockResolvedValueOnce(TEST_CATALOG).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        await render({ fetch })
        await act(async () => { catalog.reload(); catalog.reload(); await catalog.refresh(); await catalog.clear() })
        expect(catalog).toMatchObject({ snapshot: TEST_CATALOG, loaded: false, busy: false })
        expect(fetch).not.toHaveBeenCalled()
        expect(vi.spyOn(client, 'clear')).not.toHaveBeenCalled()
        await act(async () => { if (success) current.resolve(fresh); else current.reject(failure) })
        await act(async () => { old.resolve(undefined) })
        expect(catalog.loaded).toBe(true)
        expect(catalog.snapshot).toEqual(success ? fresh : TEST_CATALOG)
        expect(catalog.failure).toBe(success ? undefined : failure)
        await act(async () => { await catalog.refresh() })
        expect(catalog.notice).toBe('catalog.unchanged')
        expect(catalog.failure).toBeUndefined()
        expect(vi.spyOn(client, 'save')).not.toHaveBeenCalled()
    })

    it('an initial failure keeps an unknown cache and allows an explicit refresh to recover', async () => {
        const failure = new Error('Transport unavailable')
        client.load = vi.fn().mockRejectedValue(failure)
        client.save = vi.fn(async () => fresh)
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(fetched())
        await render({ fetch })
        expect(catalog).toMatchObject({ loaded: true, busy: false, failure })
        expect(catalog.snapshot).toBeUndefined()
        await act(async () => { await catalog.refresh() })
        expect(catalog.snapshot).toEqual(fresh)
        expect(catalog.failure).toBeUndefined()
        expect(catalog.notice).toBe('catalog.updated')
    })

    it('operation invalidation leaves the independent current read failure visible', async () => {
        const failure = new Error('Current local cache read failed')
        client.load = vi.fn().mockRejectedValue(failure)
        await render()
        await act(async () => { catalog.invalidate() })
        expect(catalog).toMatchObject({ loaded: true, busy: false, failure })
        expect(catalog.notice).toBeUndefined()
    })
})

describe('explicit catalog operations', () => {
    it('downloads again when the stored copy says nothing about pictures', async () => {
        const entries = TEST_CATALOG.catalog.entries.map(({ imageInput: _imageInput, ...entry }) => entry)
        client.load = vi.fn(async () => ({ ...TEST_CATALOG, catalog: { ...TEST_CATALOG.catalog, entries } }))
        const fetch = vi.fn<typeof globalThis.fetch>(async () => fetched())
        await render({ fetch })
        await act(async () => { await catalog.refresh() })
        expect(fetch.mock.calls[0]![1]!.headers).toEqual({ accept: 'application/json' })
        expect(catalog.notice).toBe('catalog.updated')
    })

    it('captures etag, URL, fetch and clock at the click and uses the Worker reply', async () => {
        const held = deferred<Response>(), now = vi.fn(() => new Date('2026-12-08T00:00:00Z'))
        const fetch = vi.fn<typeof globalThis.fetch>(() => held.promise)
        client.save = vi.fn(async () => fresh)
        await render({ fetch, now, url: 'https://catalog.example/first' })
        await act(async () => { void catalog.refresh() })
        const signal = fetch.mock.calls[0]![1]!.signal!
        expect(signal).toBeInstanceOf(AbortSignal)
        expect(fetch.mock.calls).toEqual([['https://catalog.example/first', {
            method: 'GET', cache: 'no-store', credentials: 'omit', signal,
            headers: { accept: 'application/json', 'if-none-match': TEST_CATALOG.etag },
        }]])
        const otherFetch = vi.fn<typeof globalThis.fetch>()
        await render({ fetch: otherFetch, now: () => new Date(0), url: 'https://catalog.example/next' })
        await act(async () => { held.resolve(fetched()) })
        expect(vi.spyOn(client, 'save')).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: 'models.dev', fetchedAt: '2026-12-08T00:00:00.000Z', etag: '"download"' }))
        expect(catalog.snapshot).toEqual(fresh)
        expect(catalog).toMatchObject({ busy: false, notice: 'catalog.updated' })
        expect(now).toHaveBeenCalledTimes(1)
        expect(otherFetch).not.toHaveBeenCalled()
    })

    it.each(['network', 'json', 'mapper', 'worker', 'transport'] as const)('keeps the confirmed cache after %s failure and recovers only on explicit retry', async kind => {
        const sendFailure = new RequestError({ code: 'CONFIG_INVALID', message: 'Worker rejected the catalog.', retryable: false, reason: 'catalog-invalid' })
        const fetch = vi.fn<typeof globalThis.fetch>()
        if (kind === 'network') fetch.mockRejectedValueOnce(new TypeError('offline'))
        else fetch.mockResolvedValueOnce(kind === 'json' ? new Response('broken JSON') : kind === 'mapper' ? Response.json({ unrelated: true }) : fetched())
        fetch.mockImplementationOnce(async () => fetched())
        if (kind === 'worker' || kind === 'transport') client.save = vi.fn().mockRejectedValueOnce(kind === 'worker' ? sendFailure : new Error('send unavailable')).mockResolvedValueOnce(fresh)
        else client.save = vi.fn(async () => fresh)
        await render({ fetch })
        await act(async () => { await catalog.refresh() })
        expect(catalog.snapshot).toEqual(TEST_CATALOG)
        expect(catalog.notice).toBeUndefined()
        expect(catalog.failure).toBeDefined()
        if (kind !== 'transport') expect(catalog.failure).toMatchObject({ error: { code: kind === 'network' ? 'NETWORK_FAILED' : 'CONFIG_INVALID', ...(kind === 'network' ? {} : { reason: 'catalog-invalid' }) } })
        expect(catalog.busy).toBe(false)
        expect(fetch).toHaveBeenCalledTimes(1)
        await act(async () => { await catalog.refresh() })
        expect(catalog.snapshot).toEqual(fresh)
        expect(catalog.failure).toBeUndefined()
        expect(catalog.notice).toBe('catalog.updated')
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('a failed Clear preserves the snapshot and the next Clear adopts the actual reply', async () => {
        const failure = new Error('Clear transport failed')
        client.clear = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(fresh).mockResolvedValueOnce(undefined)
        await render()
        await act(async () => { await catalog.clear() })
        expect(catalog).toMatchObject({ snapshot: TEST_CATALOG, failure, busy: false })
        expect(catalog.notice).toBeUndefined()
        await act(async () => { await catalog.clear() })
        expect(catalog.snapshot).toEqual(fresh)
        expect(catalog.notice).toBe('catalog.cleared')
        await act(async () => { await catalog.clear() })
        expect(catalog.snapshot).toBeUndefined()
        expect(vi.spyOn(client, 'clear')).toHaveBeenCalledTimes(3)
    })

    it.each(['refresh', 'clear'] as const)('reserves %s before the first await and rejects same-tick duplicate or competing writes', async kind => {
        const held = deferred<Response>(), cleared = deferred<RemoteCatalogSnapshot | undefined>()
        const fetch = vi.fn<typeof globalThis.fetch>(() => held.promise)
        client.clear = vi.fn(() => cleared.promise)
        await render({ fetch })
        await act(async () => { void catalog[kind](); void catalog.refresh(); void catalog.clear() })
        expect(catalog.busy).toBe(true)
        expect(fetch).toHaveBeenCalledTimes(kind === 'refresh' ? 1 : 0)
        expect(vi.spyOn(client, 'clear')).toHaveBeenCalledTimes(kind === 'clear' ? 1 : 0)
        await act(async () => { if (kind === 'refresh') held.resolve(unchanged()); else cleared.resolve(undefined) })
        expect(catalog.busy).toBe(false)
    })

    it.each(['ready', 'busy', 'alive', 'visit'] as const)('direct hook calls respect current Settings / Providers eligibility: %s', async field => {
        const state = settingsScope()
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(unchanged())
        await render({ fetch })
        if (field === 'busy') state.busy = true
        else if (field === 'visit') state.visit = undefined
        else state[field] = false
        await act(async () => { await catalog.refresh(); await catalog.clear() })
        expect(fetch).not.toHaveBeenCalled()
        expect(vi.spyOn(client, 'clear')).not.toHaveBeenCalled()
        expect(catalog.busy).toBe(false)
    })

    it.each(['ready', 'busy', 'lifecycle', 'visit'] as const)('rechecks %s after asynchronous JSON and before saving', async field => {
        const state = settingsScope(), json = deferred<unknown>()
        const response = fetched()
        response.json = vi.fn(() => json.promise)
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response)
        await render({ fetch })
        await act(async () => { void catalog.refresh() })
        expect(vi.spyOn(response, 'json')).toHaveBeenCalledTimes(1)
        if (field === 'busy') state.busy = true
        else if (field === 'lifecycle') state.lifecycle = {}
        else if (field === 'visit') state.visit = 1
        else state.ready = false
        await act(async () => { json.resolve(MODELS_DEV_JSON) })
        expect(vi.spyOn(client, 'save')).not.toHaveBeenCalled()
        expect(catalog).toMatchObject({ snapshot: TEST_CATALOG, busy: false })
        expect(catalog.notice).toBeUndefined()
        expect(catalog.failure).toBeUndefined()
    })
})

describe('retired downloads and issued writes', () => {
    it('a local reload closes readiness before abort can reenter a new download', async () => {
        const old = deferred<Response>(), read = deferred<RemoteCatalogSnapshot | undefined>()
        const fetch = vi.fn<typeof globalThis.fetch>(() => old.promise)
        client.load = vi.fn().mockResolvedValueOnce(TEST_CATALOG).mockReturnValueOnce(read.promise)
        await render({ fetch })
        await act(async () => { void catalog.refresh() })
        const signal = fetch.mock.calls[0]![1]!.signal!
        signal.addEventListener('abort', () => { void catalog.refresh() }, { once: true })
        await act(async () => { catalog.reload() })
        expect(signal.aborted).toBe(true)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(catalog).toMatchObject({ loaded: false, busy: false, snapshot: TEST_CATALOG })
        await act(async () => { read.resolve(fresh); old.resolve(fetched()) })
        expect(catalog.snapshot).toEqual(fresh)
        expect(vi.spyOn(client, 'save')).not.toHaveBeenCalled()
        expect(catalog.notice).toBeUndefined()
    })
    it.each([true, false])('retires before synchronous abort callbacks and does not let old completion clear the new busy (%s)', async success => {
        const old = deferred<Response>(), current = deferred<Response>()
        const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        await render({ fetch })
        await act(async () => { void catalog.refresh() })
        const signal = fetch.mock.calls[0]![1]!.signal!
        signal.addEventListener('abort', () => { void catalog.refresh() }, { once: true })
        await act(async () => { catalog.invalidate() })
        expect(signal.aborted).toBe(true)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(catalog.busy).toBe(true)
        await act(async () => { if (success) old.resolve(fetched()); else old.reject(new Error('late old network failure')) })
        expect(vi.spyOn(client, 'save')).not.toHaveBeenCalled()
        expect(catalog.busy).toBe(true)
        expect(catalog.notice).toBeUndefined()
        expect(catalog.failure).toBeUndefined()
        await act(async () => { current.resolve(unchanged()) })
        expect(catalog).toMatchObject({ busy: false, notice: 'catalog.unchanged' })
    })

    it.each([true, false])('ignores a retired download after the next operation has its own feedback (%s)', async success => {
        const old = deferred<Response>()
        const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('current network failure'))
        await render({ fetch })
        await act(async () => { void catalog.refresh(); catalog.invalidate(); await catalog.refresh() })
        const currentFailure = catalog.failure
        expect(currentFailure).toMatchObject({ error: { code: 'NETWORK_FAILED' } })
        await act(async () => { if (success) old.resolve(fetched()); else old.reject(new Error('old failure')) })
        expect(catalog.failure).toBe(currentFailure)
        expect(catalog.notice).toBeUndefined()
        expect(vi.spyOn(client, 'save')).not.toHaveBeenCalled()
    })

    it('Settings owner replacement cancels a download without replacing the independent cache read', async () => {
        settingsScope()
        const old = deferred<Response>(), fetch = vi.fn<typeof globalThis.fetch>(() => old.promise)
        await render({ fetch })
        await act(async () => { void catalog.refresh() })
        settingsScope()
        await render({ fetch })
        expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true)
        expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(1)
        expect(catalog.snapshot).toEqual(TEST_CATALOG)
        await act(async () => { old.resolve(fetched()) })
        expect(vi.spyOn(client, 'save')).not.toHaveBeenCalled()
        expect(catalog.notice).toBeUndefined()
    })

    it.each(['refresh', 'clear'] as const)('fences an issued %s until settle, coalesces return reads, and adopts only the fresh local truth', async kind => {
        for (const success of [true, false]) {
            const write = deferred<RemoteCatalogSnapshot | undefined>(), reread = deferred<RemoteCatalogSnapshot | undefined>()
            client = {
                load: vi.fn().mockResolvedValueOnce(TEST_CATALOG).mockReturnValueOnce(reread.promise),
                save: vi.fn(() => write.promise), clear: vi.fn(() => write.promise),
            }
            const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(fetched())
            await render({ fetch })
            await act(async () => { void catalog[kind]() })
            expect(vi.spyOn(client, kind === 'refresh' ? 'save' : 'clear')).toHaveBeenCalledTimes(1)
            await act(async () => { catalog.invalidate(); catalog.reload(); catalog.reload(); void catalog.refresh(); void catalog.clear() })
            expect(catalog).toMatchObject({ busy: true, loaded: false, snapshot: TEST_CATALOG })
            expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(1)
            expect(fetch).toHaveBeenCalledTimes(kind === 'refresh' ? 1 : 0)
            await act(async () => { if (success) write.resolve(undefined); else write.reject(new Error('retired write failed')) })
            expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(2)
            expect(catalog).toMatchObject({ busy: false, loaded: false, snapshot: TEST_CATALOG })
            expect(catalog.notice).toBeUndefined()
            expect(catalog.failure).toBeUndefined()
            await act(async () => { reread.resolve(fresh) })
            expect(catalog).toMatchObject({ loaded: true, snapshot: fresh })
            expect(vi.spyOn(client, 'save')).toHaveBeenCalledTimes(kind === 'refresh' ? 1 : 0)
            expect(vi.spyOn(client, 'clear')).toHaveBeenCalledTimes(kind === 'clear' ? 1 : 0)
        }
    })

    it.each([true, false])('a retired write without a return read still schedules one local reread, including read failure (%s)', async success => {
        const write = deferred<RemoteCatalogSnapshot | undefined>()
        const failure = new Error('Latest local read failed')
        client.clear = vi.fn(() => write.promise)
        client.load = vi.fn().mockResolvedValueOnce(TEST_CATALOG).mockRejectedValueOnce(failure)
        await render()
        await act(async () => { void catalog.clear(); catalog.invalidate() })
        expect(catalog).toMatchObject({ loaded: true, busy: true, snapshot: TEST_CATALOG })
        await act(async () => { if (success) write.resolve(undefined); else write.reject(new Error('old clear failed')) })
        expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(2)
        expect(catalog).toMatchObject({ loaded: true, busy: false, snapshot: TEST_CATALOG, failure })
        expect(catalog.notice).toBeUndefined()
        expect(vi.spyOn(client, 'clear')).toHaveBeenCalledTimes(1)
    })

    it.each([
        { kind: 'refresh', success: true }, { kind: 'refresh', success: false },
        { kind: 'clear', success: true }, { kind: 'clear', success: false },
    ] as const)('a source-replaced issued $kind ($success) cannot reread or release the new operation', async ({ kind, success }) => {
        const old = deferred<RemoteCatalogSnapshot | undefined>(), current = deferred<Response>()
        client.save = vi.fn(() => old.promise)
        client.clear = vi.fn(() => old.promise)
        const fetch = vi.fn<typeof globalThis.fetch>()
        if (kind === 'refresh') fetch.mockResolvedValueOnce(fetched())
        fetch.mockReturnValueOnce(current.promise)
        await render({ fetch })
        await act(async () => { void catalog[kind]() })
        const replacement: CatalogClient = { load: vi.fn(async () => fresh), save: vi.fn(), clear: vi.fn() }
        await render({ fetch }, replacement)
        await act(async () => { void catalog.refresh() })
        await act(async () => { if (success) old.resolve(TEST_CATALOG); else old.reject(new Error('retired source write failed')) })
        expect(catalog).toMatchObject({ busy: true, snapshot: fresh })
        expect(catalog.notice).toBeUndefined()
        expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(replacement, 'load')).toHaveBeenCalledTimes(1)
        await act(async () => { current.resolve(unchanged()) })
        expect(catalog).toMatchObject({ busy: false, notice: 'catalog.unchanged' })
    })

    it('unmount retires and aborts an unfinished download; a fetch ignoring signal cannot save', async () => {
        const old = deferred<Response>(), fetch = vi.fn<typeof globalThis.fetch>(() => old.promise)
        await render({ fetch })
        await act(async () => { void catalog.refresh() })
        await unmount()
        expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true)
        await act(async () => { old.resolve(fetched()) })
        expect(vi.spyOn(client, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(1)
    })

    it.each(['refresh', 'clear'] as const)('an unmounted issued %s never sends a reread or compensating write', async kind => {
        const old = deferred<RemoteCatalogSnapshot | undefined>(), fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(fetched())
        client.save = vi.fn(() => old.promise)
        client.clear = vi.fn(() => old.promise)
        await render({ fetch })
        await act(async () => { void catalog[kind]() })
        await unmount()
        await act(async () => { old.reject(new Error('settled after unmount')) })
        expect(vi.spyOn(client, 'load')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(client, 'save')).toHaveBeenCalledTimes(kind === 'refresh' ? 1 : 0)
        expect(vi.spyOn(client, 'clear')).toHaveBeenCalledTimes(kind === 'clear' ? 1 : 0)
    })
})
