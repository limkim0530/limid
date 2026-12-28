import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { CDPSession, Frame, Page } from '@playwright/test'
import { assertBfcacheInitial, assertBfcacheRestored, encodeBfcacheReport, observeBfcachePage } from './bfcache'
import type { BfcacheDocumentObserver, BfcacheSnapshot } from './bfcache-observer'
import { waitForFramePolicyApplication } from './frame-context'

// Deterministic CDP transport tests exercise the actual helper without spending a browser timeout on rejected data.
vi.mock('@playwright/test', () => ({ expect: { poll: (read: () => Promise<boolean>) => ({ toBe: async (wanted: boolean) => {
    for (let index = 0; index < 3; index++) if (await read() === wanted) return
    throw new Error('Controlled poll did not observe the required current policy')
} }) } }))

const initial = (): BfcacheSnapshot => ({ status: 'current', token: 'original-a', url: 'http://127.0.0.1/a', timeOrigin: 123,
    total: 1, dropped: 0, events: [{ type: 'pageshow', persisted: false, trusted: true, now: 1, seq: 1 }] })
const restored = (): BfcacheSnapshot => ({ ...initial(), total: 3, events: [...initial().events,
    { type: 'pagehide', persisted: true, trusted: true, now: 2, seq: 2 }, { type: 'pageshow', persisted: true, trusted: true, now: 3, seq: 3 }] })

describe('native cache evidence rejection', () => {
    it('accepts only the current original document and exact new hide/show round', () => {
        assertBfcacheInitial(initial()); assertBfcacheRestored(initial(), restored())
        const next = restored(), later = { ...next, total: 5, events: [...next.events,
            { type: 'pagehide' as const, persisted: true, trusted: true, now: 4, seq: 4 }, { type: 'pageshow' as const, persisted: true, trusted: true, now: 5, seq: 5 }] }
        assertBfcacheRestored(next, later)
        expect(() => assertBfcacheRestored(initial(), later)).toThrow('exact history round')
    })

    it.each(['token', 'timeOrigin', 'url'] as const)('rejects a reloaded or wrong document when %s differs', field => {
        const value = restored()
        if (field === 'timeOrigin') value.timeOrigin += 1
        else value[field] += '-replacement'
        expect(() => assertBfcacheRestored(initial(), value)).toThrow('original cache document')
    })

    it.each([[1, 'persisted'], [2, 'persisted'], [1, 'trusted'], [2, 'trusted']] as const)('rejects event %s with false %s', (index, field) => {
        const value = restored(); value.events[index]![field] = false
        expect(() => assertBfcacheRestored(initial(), value)).toThrow('trusted persisted')
    })

    it('rejects missing initial evidence, replaced documents and altered retained events', () => {
        const value = initial(); value.events[0]!.trusted = false
        expect(() => assertBfcacheInitial(value)).toThrow('trusted initial')
        expect(() => assertBfcacheRestored(initial(), { ...restored(), status: 'replaced' })).toThrow('unavailable')
        const changed = restored(); changed.events[0]!.now += 1
        expect(() => assertBfcacheRestored(initial(), changed)).toThrow('evidence changed')
    })

    it('rejects an invalid sequence or silent overflow, and measures report capacity in UTF-8 bytes', () => {
        const value = restored(); value.events[2]!.seq = 9
        expect(() => assertBfcacheRestored(initial(), value)).toThrow('transition data')
        expect(() => assertBfcacheRestored(initial(), { ...restored(), dropped: 1 })).toThrow('invalid')
        expect(encodeBfcacheReport({ text: '中'.repeat(20_000) }).byteLength).toBeLessThanOrEqual(64 * 1024)
        expect(() => encodeBfcacheReport({ text: '中'.repeat(22_000) })).toThrow('64 KiB')
    })
})

function fakePage() {
    const emitter = new EventEmitter()
    let closed = false, key = ''
    const evaluate = vi.fn(async (fn: (argument: string) => unknown, argument: string) => fn(argument))
    const close = vi.fn(async () => {
        closed = true
        ;(Reflect.get(window, key) as BfcacheDocumentObserver | undefined)?.dispose()
        emitter.emit('close')
    })
    const addInitScript = vi.fn(async (fn: (argument: { key: string; urls: readonly string[] }) => unknown, argument: { key: string; urls: readonly string[] }) => { key = argument.key; fn(argument) })
    const page = Object.assign(emitter, { isClosed: () => closed, url: () => location.href, evaluate, close, addInitScript }) as unknown as Page
    return { page, emitter, evaluate, close, addInitScript }
}

describe('cache Page ownership and cleanup', () => {
    it('owns only its Page and removes its listeners and init-script documents exactly once', async () => {
        const fake = fakePage(), observer = await observeBfcachePage(fake.page, [location.href, location.href + 'b'])
        window.dispatchEvent(new PageTransitionEvent('pageshow'))
        expect(await observer.snapshot()).toMatchObject({ url: location.href, total: 1 })
        await observer.dispose(); await observer.dispose()
        expect(fake.close).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
        await expect(observer.snapshot()).rejects.toThrow('closed')
    })

    it('rejects a snapshot that resolves after the Page has closed', async () => {
        const fake = fakePage(), observer = await observeBfcachePage(fake.page, [location.href, location.href + 'b'])
        let release: ((value: BfcacheSnapshot) => void) | undefined
        fake.evaluate.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
        const pending = observer.snapshot()
        await fake.close(); release!(initial())
        await expect(pending).rejects.toThrow('closed during observation')
        await observer.dispose(); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('preserves an installation failure while closing its Page and removing the Node listener', async () => {
        const fake = fakePage(), original = new Error('controlled init failure')
        fake.addInitScript.mockRejectedValue(original)
        await expect(observeBfcachePage(fake.page, [location.href, location.href + 'b'])).rejects.toBe(original)
        expect(fake.close).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('closes the owned Page even when current-document cleanup fails', async () => {
        const fake = fakePage(), observer = await observeBfcachePage(fake.page, [location.href, location.href + 'b'])
        fake.evaluate.mockRejectedValueOnce(new Error('controlled cleanup failure'))
        await expect(observer.dispose()).rejects.toThrow('controlled cleanup failure')
        expect(fake.close).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })
})

function policyTransport({ ambiguous = false, missingUnique = false, serials = [2] } = {}) {
    const emitter = new EventEmitter(), url = 'http://127.0.0.1/a'
    let loader = 'original-loader', closed = false, uniqueId = 'current-kernel', duringRead: (() => void) | undefined
    const send = vi.fn(async (method: string, parameters?: { uniqueContextId?: string; contextId?: number }) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'root', loaderId: loader, url } } }
        if (method === 'Runtime.enable') {
            emitter.emit('Runtime.executionContextCreated', { context: { id: 10, uniqueId: 'page-world', auxData: { frameId: 'root' } } })
            emitter.emit('Runtime.executionContextCreated', { context: { id: 11, ...(missingUnique ? {} : { uniqueId }), auxData: { frameId: 'root' } } })
            emitter.emit('Runtime.executionContextCreated', { context: { id: 12, uniqueId: 'other-frame', auxData: { frameId: 'other' } } })
            if (ambiguous) emitter.emit('Runtime.executionContextCreated', { context: { id: 13, uniqueId: 'ambiguous-kernel', auxData: { frameId: 'root' } } })
            return {}
        }
        if (method === 'Runtime.evaluate') {
            const matches = parameters?.uniqueContextId === uniqueId || parameters?.uniqueContextId === 'ambiguous-kernel'
            const value = matches ? { policy: { enabled: true, serial: serials.length > 1 ? serials.shift()! : serials[0] } } : null
            if (matches) duringRead?.()
            return { result: { value } }
        }
        throw new Error('Unexpected policy transport operation')
    })
    const detach = vi.fn(async () => undefined), inspector = Object.assign(emitter, { send, detach }) as unknown as CDPSession
    const frame = { url: () => url, name: () => '', isDetached: () => false, page: () => page } as unknown as Frame
    const page = { isClosed: () => closed, mainFrame: () => frame, context: () => ({ newCDPSession: async () => inspector }) } as unknown as Page
    return { page, frame, send, detach, emitter, replaceLoader: () => { loader = 'replacement-loader' }, close: () => { closed = true },
        readHook: (fn: () => void) => { duringRead = fn }, replaceWorld: () => {
            emitter.emit('Runtime.executionContextDestroyed', { executionContextId: 11 }); uniqueId = 'replacement-kernel'
            emitter.emit('Runtime.executionContextCreated', { context: { id: 11, uniqueId, auxData: { frameId: 'root' } } })
        } }
}

describe('current exact-world policy serial', () => {
    it('waits for a newer serial with the same enabled verdict and uses unique IDs without keeping the old binding', async () => {
        const fake = policyTransport({ serials: [1, 2] })
        expect(await waitForFramePolicyApplication(fake.page, fake.frame, 'extension', { afterSerial: 1, enabled: true })).toEqual({ enabled: true, serial: 2 })
        expect(fake.send.mock.calls.filter(call => call[0] === 'Runtime.evaluate').every(call => call[1]?.contextId === undefined && !!call[1]?.uniqueContextId)).toBe(true)
        expect(fake.send.mock.calls.some(call => call[1]?.uniqueContextId === 'other-frame')).toBe(false)
        expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
        fake.replaceWorld()
        expect(await waitForFramePolicyApplication(fake.page, fake.frame, 'extension')).toEqual({ enabled: true, serial: 2 })
        expect(fake.send.mock.calls.at(-1)?.[0]).toBe('Page.getFrameTree')
        expect(fake.detach).toHaveBeenCalledTimes(2); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('rejects the old serial even when enabled already matches', async () => {
        const fake = policyTransport({ serials: [1] })
        await expect(waitForFramePolicyApplication(fake.page, fake.frame, 'extension', { afterSerial: 1, enabled: true })).rejects.toThrow('required current policy')
        expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('rejects an ambiguous world instead of choosing the first matching extension', async () => {
        const fake = policyTransport({ ambiguous: true })
        await expect(waitForFramePolicyApplication(fake.page, fake.frame, 'extension')).rejects.toThrow('ambiguous')
        expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it.each(['replacement', 'close'] as const)('rejects a policy read across Page %s', change => {
        const fake = policyTransport()
        fake.readHook(change === 'replacement' ? fake.replaceLoader : fake.close)
        return expect(waitForFramePolicyApplication(fake.page, fake.frame, 'extension')).rejects.toThrow(/replacement|retired/)
    })

    it('never uses a reusable numeric ID when unique context identity is absent', async () => {
        const fake = policyTransport({ missingUnique: true })
        await expect(waitForFramePolicyApplication(fake.page, fake.frame, 'extension')).rejects.toThrow('required current policy')
        expect(fake.send.mock.calls.every(call => call[1]?.contextId === undefined)).toBe(true)
        expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('rejects a late initial result when the numeric ID was reused by a new unique world', async () => {
        const fake = policyTransport(); fake.readHook(fake.replaceWorld)
        await expect(waitForFramePolicyApplication(fake.page, fake.frame, 'extension')).rejects.toThrow('retired during binding')
        expect(fake.send.mock.calls.some(call => call[1]?.uniqueContextId === 'replacement-kernel')).toBe(false)
        expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })
})
