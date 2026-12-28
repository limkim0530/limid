import { DEFAULT_SETTINGS } from '@limid/contracts'
import { SYNC_STORAGE_KEY } from '@limid/contracts/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeStorageArea } from '../../test-utils/fakes'
import { createSyncGate } from './load-sync-runtime'
import { SYNC_RUNTIME_KEY, type SyncAlarms, type SyncRuntime, type SyncRuntimeDeps } from './sync-runtime-api'

const options = { id: 'ext', url: 'chrome-extension://ext/options.html' }
const status = { version: 1, type: 'sync.status' }

function setup(connected: boolean, { script = true, accepted = true } = {}) {
    const runtime = {
        handle: vi.fn<SyncRuntime['handle']>(async () => ({ version: 1, type: 'sync.state', payload: { running: false, results: {} } })),
        deleting: vi.fn<SyncRuntime['deleting']>(async (_block, _id, remove) => remove()),
        scheduled: vi.fn<SyncRuntime['scheduled']>(async () => undefined),
    }
    const create = vi.fn(() => runtime)
    const importScripts = vi.fn(() => { if (script) vi.stubGlobal(SYNC_RUNTIME_KEY, create) })
    vi.stubGlobal('importScripts', importScripts)
    const area = fakeStorageArea(connected ? { [SYNC_STORAGE_KEY]: { version: 1 } } : {})
    const planned = new Map<string, number>()
    const alarms: SyncAlarms = {
        get: vi.fn(async (name: string) => { const scheduledTime = planned.get(name); return scheduledTime === undefined ? undefined : { scheduledTime } }),
        create: vi.fn(async (name: string, { delayInMinutes }: { delayInMinutes: number }) => { planned.set(name, Date.now() + delayInMinutes * 60_000) }),
        clear: vi.fn(async (name: string) => planned.delete(name)),
    }
    return { runtime, create, importScripts, alarms, planned, gate: createSyncGate('ext', { area, alarms, defaultSettings: DEFAULT_SETTINGS, accepted: async () => accepted } as unknown as SyncRuntimeDeps & { accepted: () => Promise<boolean> }) }
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('createSyncGate', () => {
    it('answers the settings page only, and only known requests', async () => {
        const { gate, runtime, importScripts, create } = setup(false)
        for (const sender of [{ id: 'ext', url: 'chrome-extension://ext/sidepanel.html' }, { id: 'ext', url: 'https://example.com/options.html', tab: { id: 1 } }, { id: 'other', url: options.url }]) expect(gate.handle(status, sender)).toBeUndefined()
        expect(gate.handle({ version: 1, type: 'sync.password' }, options)).toBeUndefined()
        expect(gate.handle({ ...status, extra: true }, options)).toBeUndefined()
        expect(importScripts).not.toHaveBeenCalled()
        await gate.handle(status, options)
        await gate.handle(status, options)
        expect(runtime.handle).toHaveBeenCalledTimes(2)
        expect(importScripts).toHaveBeenCalledExactlyOnceWith('sync-runtime.js')
        expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: 'sync' }))
    })

    it('does not involve the script in a deletion without a connection', async () => {
        const { gate, runtime, importScripts } = setup(false)
        const remove = vi.fn(async () => true)
        expect(await gate.deleting('vocabulary', 'v1', remove)).toBe(true)
        expect(remove).toHaveBeenCalledOnce()
        expect(importScripts).not.toHaveBeenCalled()
        expect(runtime.deleting).not.toHaveBeenCalled()
    })

    it('has a deletion noted while connected, or once a connection is being made', async () => {
        const connected = setup(true)
        expect(await connected.gate.deleting('history', undefined, async () => true)).toBe(true)
        expect(connected.runtime.deleting).toHaveBeenCalledExactlyOnceWith('history', undefined, expect.any(Function))
        vi.unstubAllGlobals()
        const connecting = setup(false)
        await connecting.gate.handle(status, options)
        await connecting.gate.deleting('vocabulary', 'v1', async () => true)
        expect(connecting.runtime.deleting).toHaveBeenCalledOnce()
    })

    it('brings the next run forward once for several changes, and never delays it', async () => {
        vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
        const { gate, alarms, planned, importScripts } = setup(true)
        await gate.changed()
        expect(alarms.create).not.toHaveBeenCalled()
        planned.set('sync', Date.now() + 30 * 60_000)
        await gate.changed()
        expect([...planned]).toEqual([['sync', 1_060_000]])
        vi.setSystemTime(1_040_000)
        await gate.changed()
        expect([...planned]).toEqual([['sync', 1_060_000]])
        expect(alarms.create).toHaveBeenCalledExactlyOnceWith('sync', { delayInMinutes: 1, periodInMinutes: 30 })
        // Waiting after an error.
        planned.clear()
        planned.set('sync-retry', Date.now() + 60 * 60_000)
        await gate.changed()
        expect([...planned.keys()]).toEqual(['sync-retry'])
        expect(importScripts).not.toHaveBeenCalled()
    })

    it('plans a run a minute after a browser start or an update, with a connection only', async () => {
        vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
        const idle = setup(false)
        await idle.gate.started()
        expect(idle.planned.size).toBe(0)
        vi.unstubAllGlobals()
        const { gate, planned, importScripts } = setup(true)
        planned.set('sync-retry', 9_000_000)
        await gate.started()
        expect([...planned]).toEqual([['sync', 1_060_000]])
        expect(importScripts).not.toHaveBeenCalled()
    })

    it('neither plans nor runs without the agreement to send data, and drops the alarm that fired', async () => {
        const { gate, planned, importScripts } = setup(true, { accepted: false })
        await gate.started()
        expect(planned.size).toBe(0)
        planned.set('sync', 1).set('sync-retry', 1)
        await gate.alarm('sync')
        expect([...planned.keys()]).toEqual(['sync-retry'])
        await gate.alarm('sync-retry')
        expect(planned.size).toBe(0)
        expect(importScripts).not.toHaveBeenCalled()
    })

    it('runs for its own alarms, and soon after another kind of data was chosen', async () => {
        const { gate, runtime, planned } = setup(true)
        await gate.alarm('other')
        expect(runtime.scheduled).not.toHaveBeenCalled()
        await gate.alarm('sync')
        await gate.alarm('sync-retry')
        expect(runtime.scheduled).toHaveBeenCalledTimes(2)
        const later = Date.now() + 30 * 60_000
        planned.set('sync', later)
        await gate.handle(status, options)
        expect(planned.get('sync')).toBe(later)
        await gate.handle({ version: 1, type: 'sync.blocks', payload: { settings: true, vocabulary: true, history: true } }, options)
        expect(planned.get('sync')).toBeLessThan(later)
    })

    it('rejects a request when the script is missing', async () => {
        const { gate } = setup(false, { script: false })
        await expect(gate.handle(status, options)).rejects.toThrow()
    })
})
