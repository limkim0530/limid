import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Handoff, WorkbenchSession, WorkbenchSnapshot } from '@limid/contracts'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { deferred } from '../../test-utils/vocabulary'
import { useWorkbenchHandoff } from './use-workbench-handoff'

const snapshot = (text: string): WorkbenchSnapshot => ({ text, sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' }, result: text + ' result', outputRenderingFormat: 'text', status: 'completed', language: { targetLanguage: 'en', sourceLanguage: 'zh-Hans', sourceKind: 'assumed' } })
const incoming = (id: string): Handoff => ({ id, createdAt: 1, snapshot: snapshot(id) })
let root: Root, element: HTMLDivElement, hook: ReturnType<typeof useWorkbenchHandoff>
let current: WorkbenchSnapshot, pending: Handoff | undefined, remote: WorkbenchSession
let windowId: number, token: number, sequence: number, alive: boolean, identity: object
let client: ReturnType<typeof createWorkbenchClient>, consume: Mock<(id: string) => Promise<unknown>>, read: Mock<() => Promise<WorkbenchSession>>
let opened: WorkbenchSnapshot[], archived: WorkbenchSnapshot[], paused: boolean, resumed: number
let ownerValue: { current(): boolean; captureLifecycle(): { current(): boolean } }
function renewOwner() { const captured = identity; ownerValue = { current: () => alive && identity === captured, captureLifecycle: () => ({ current: () => alive && identity === captured }) } }

function Harness() {
    hook = useWorkbenchHandoff({ client, owner: ownerValue, ready: true, getWindow: () => windowId, getPending: () => pending, getSequence: () => sequence,
        updatePending: next => { pending = next }, getToken: () => token, isCurrent: value => alive && value === token,
        pauseSaving: () => { paused = true }, resumeSaving: () => { paused = false; resumed++ }, beforeReceive: () => undefined,
        acceptSnapshot: value => { archived.push(structuredClone(current)); current = structuredClone(value); opened.push(current); token++ },
    })
    return <div>{current.text}</div>
}
const render = async () => { await act(async () => root.render(<Harness />)) }
const arrive = async (value: Handoff) => { pending = value; remote.pending = structuredClone(value); sequence++; await render() }
const commit = (value: Handoff) => { remote = { schemaVersion: 2, draft: structuredClone(value.snapshot) }; return { version: 1 as const, type: 'workbench.session' as const, consumed: true, payload: structuredClone(remote) } }

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    current = snapshot('old'); pending = undefined; remote = { schemaVersion: 2, draft: current }
    windowId = 1; token = 0; sequence = 0; alive = true; identity = {}; renewOwner()
    opened = []; archived = []; paused = false; resumed = 0
    consume = vi.fn(async (id: string) => commit(incoming(id)))
    read = vi.fn(async () => structuredClone(remote))
    client = createWorkbenchClient(async request => {
        if (request.type === 'workbench.handoff.consume') return consume(request.id)
        if (request.type === 'workbench.session.get') return { version: 1, type: 'workbench.session', payload: await read() }
        if (request.type === 'workbench.session.save') return { version: 1, type: 'ok' }
        throw new Error('Unexpected request')
    })
})
afterEach(async () => { alive = false; await act(async () => root.unmount()); element.remove() })

describe('direct handoff commit and recovery', () => {
    it('automatically consumes a nonempty workspace once and captures the latest result after the commit', async () => {
        const held = deferred<unknown>(); consume.mockImplementationOnce(() => held.promise)
        await render(); await arrive(incoming('A'))
        expect(consume).toHaveBeenCalledExactlyOnceWith('A')
        expect(current.text).toBe('old'); expect(paused).toBe(true)
        await arrive(incoming('A'))
        current = { ...current, result: 'latest partial', status: 'cancelled' }
        await act(async () => held.resolve(commit(incoming('A'))))
        expect(opened.map(value => value.text)).toEqual(['A'])
        expect(archived[0]?.result).toBe('latest partial')
        expect(archived[0]?.autoTargets).toEqual({ first: 'zh-Hans', second: 'en' })
        expect(opened[0]?.language?.targetLanguage).toBe('en')
        expect(resumed).toBe(1); expect(consume).toHaveBeenCalledTimes(1)
    })
    it('keeps a newer ID when an older consume completes and accepts only the newer task', async () => {
        const a = deferred<unknown>(), b = deferred<unknown>()
        consume.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise)
        await render(); await arrive(incoming('A')); await arrive(incoming('B'))
        await act(async () => a.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming('A').snapshot } }))
        expect(current.text).toBe('old'); expect(pending?.id).toBe('B')
        expect(consume.mock.calls.map(call => call[0])).toEqual(['A', 'B'])
        await act(async () => b.resolve(commit(incoming('B'))))
        expect(opened.map(value => value.text)).toEqual(['B'])
    })
    it('reconciles a lost response by reading the consumed draft once without consuming twice', async () => {
        consume.mockImplementationOnce(async () => { commit(incoming('A')); throw new Error('reply lost') })
        await render(); await arrive(incoming('A'))
        expect(opened.map(value => value.text)).toEqual(['A'])
        expect(consume).toHaveBeenCalledTimes(1); expect(read).toHaveBeenCalledTimes(1)
        expect(hook.failure).toBeUndefined(); expect(paused).toBe(false)
    })
    it('does not retry a failed write automatically and retries the exact ID only after another authoritative read', async () => {
        consume.mockRejectedValueOnce(new Error('write failed'))
        await render(); await arrive(incoming('A')); await render(); await render()
        expect(current.text).toBe('old'); expect(hook.failure?.uncertain).toBe(false)
        expect(consume).toHaveBeenCalledTimes(1); expect(read).toHaveBeenCalledTimes(1)
        await act(async () => hook.retry())
        expect(opened.map(value => value.text)).toEqual(['A'])
        expect(consume).toHaveBeenCalledTimes(2); expect(read).toHaveBeenCalledTimes(2)
    })
    it('keeps saving paused when both response and reread fail, then recovers without a second consumption', async () => {
        consume.mockImplementationOnce(async () => { commit(incoming('A')); throw new Error('reply lost') })
        read.mockRejectedValueOnce(new Error('read lost'))
        await render(); await arrive(incoming('A'))
        expect(hook.failure?.uncertain).toBe(true); expect(current.text).toBe('old'); expect(paused).toBe(true); expect(resumed).toBe(0)
        await act(async () => hook.retry())
        expect(opened.map(value => value.text)).toEqual(['A'])
        expect(consume).toHaveBeenCalledTimes(1); expect(read).toHaveBeenCalledTimes(2)
    })
    it('lets a different ID recover an uncertain receipt and does not revive the old task', async () => {
        consume.mockRejectedValueOnce(new Error('lost')); read.mockRejectedValueOnce(new Error('lost'))
        await render(); await arrive(incoming('A')); const oldRetry = hook.retry
        await arrive(incoming('B')); await act(async () => oldRetry())
        expect(opened.map(value => value.text)).toEqual(['B'])
        expect(consume.mock.calls.map(call => call[0])).toEqual(['A', 'B'])
        expect(paused).toBe(false)
    })
    it('rejects an old window response while a new window is receiving its own task', async () => {
        const a = deferred<unknown>(), b = deferred<unknown>()
        consume.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise)
        await render(); await arrive(incoming('A'))
        windowId = 2; current = snapshot('window 2'); await arrive(incoming('B'))
        await act(async () => a.resolve(commit(incoming('A'))))
        expect(current.text).toBe('window 2'); expect(hook.taking).toBe(true)
        await act(async () => b.resolve(commit(incoming('B'))))
        expect(opened.map(value => value.text)).toEqual(['B'])
    })
    it('does not reread or write from an old client after its failure settles', async () => {
        const old = deferred<unknown>(); consume.mockImplementationOnce(() => old.promise)
        await render(); await arrive(incoming('A'))
        identity = {}; renewOwner(); current = snapshot('new owner'); pending = undefined; await render()
        await act(async () => old.reject(new Error('old failed')))
        expect(current.text).toBe('new owner'); expect(read).not.toHaveBeenCalled(); expect(opened).toEqual([])
    })
    it('retains a committed receipt after a task scope change and requires a fresh explicit retry', async () => {
        const held = deferred<unknown>(); consume.mockImplementationOnce(() => held.promise)
        await render(); await arrive(incoming('A')); token++; current = snapshot('new local task'); await render()
        await act(async () => held.resolve(commit(incoming('A'))))
        expect(current.text).toBe('new local task'); expect(paused).toBe(true); expect(hook.failure?.uncertain).toBe(true)
        await act(async () => hook.retry())
        expect(opened.map(value => value.text)).toEqual(['A']); expect(archived[0]?.text).toBe('new local task')
        expect(consume).toHaveBeenCalledTimes(1)
    })
    it('offers a new retry after the local task changes but rejects a retained old retry button', async () => {
        consume.mockRejectedValueOnce(new Error('write failed'))
        await render(); await arrive(incoming('A')); const stale = hook.retry
        token++; current = snapshot('new local task'); await render()
        await act(async () => stale())
        expect(consume).toHaveBeenCalledTimes(1)
        await act(async () => hook.retry())
        expect(opened.map(value => value.text)).toEqual(['A']); expect(archived[0]?.text).toBe('new local task')
    })
})
