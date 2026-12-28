import { contentSender, fakeFrameContext } from '../test-utils/frames'
import { workbenchSessionKey, type WorkbenchSnapshot } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { fakeStorageArea, memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import { createWorkbenchHandler } from './workbench-handler'
import type { PageFrameContext } from '../platform/chrome/frames/chrome-frame-context'

const page = { id: 'extension', url: 'chrome-extension://extension/sidepanel.html' }
const content = contentSender('https://example.com', { id: 'extension', tab: { id: 1, windowId: 5 } })
const snapshot: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text: 'Hello', sourceLanguage: 'en', targetLanguage: 'ja', result: 'Partial', status: 'cancelled', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate' }

function setup(openPanel: (windowId: number) => Promise<void> = async () => undefined) {
    const session = fakeStorageArea()
    let id = 0
    const frames = fakeFrameContext(), createId = vi.fn(() => `h${++id}`), now = vi.fn(() => 100)
    const handler = createWorkbenchHandler({ frames, extensionId: 'extension', settings: memorySettings(TEST_SETTINGS), session, openPanel, createId, now })
    return { session, handler, frames, createId, now }
}

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
}

describe('workspace sessions and handoff', () => {
    it('initializes only a missing current session and rejects null without rewriting it', async () => {
        const { handler, session } = setup()
        const read = { version: 1, type: 'workbench.session.get', windowId: 5 }
        expect(await handler(read, page)).toMatchObject({ payload: { schemaVersion: 2 } })
        session.data[workbenchSessionKey(5)] = null
        const set = vi.spyOn(session, 'set')
        expect(await handler(read, page)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'workspace-unreadable' } } })
        expect(await handler({ version: 1, type: 'workbench.session.save', windowId: 5, payload: { ...snapshot, text: 'The bank is open.', contextualLookup: { start: 4, end: 8 } } }, page)).toMatchObject({ type: 'error' })
        expect(set).not.toHaveBeenCalled()
        expect(session.data[workbenchSessionKey(5)]).toBeNull()
    })

    it('allows a validated Quick context handoff synchronously and preserves its range through consumption', async () => {
        const opened: number[] = []
        const { handler, session } = setup(async (id) => { opened.push(id) })
        const value = { ...snapshot, text: 'The bank is open.', contextualLookup: { start: 4, end: 8 } }
        const request = handler({ version: 1, type: 'workbench.handoff', windowId: 999, payload: value }, content)
        expect(opened).toEqual([5])
        value.contextualLookup.start = 5
        expect(await request).toEqual({ version: 1, type: 'ok' })
        expect(session.data[workbenchSessionKey(5)]).toMatchObject({ pending: { snapshot: { ...value, contextualLookup: { start: 4, end: 8 } } } })
        expect(session.data[workbenchSessionKey(999)]).toBeUndefined()
        expect(await handler({ version: 1, type: 'workbench.handoff.consume', windowId: 5, id: 'h1' }, page)).toMatchObject({ consumed: true, payload: { draft: { contextualLookup: { start: 4, end: 8 } } } })
        value.contextualLookup.start = 4
        expect(await handler({ version: 1, type: 'workbench.session.save', windowId: 5, payload: value }, page)).toMatchObject({ payload: { draft: value } })
        expect(await handler({ version: 1, type: 'workbench.session.get', windowId: 5 }, page)).toMatchObject({ payload: { draft: value } })
    })
    it.each([
        { id: 'other', url: 'https://example.com', tab: { windowId: 5 } },
        { id: 'extension', url: 'chrome-extension://extension/options.html', tab: { windowId: 5 } },
        { id: 'extension', url: 'https://example.com' },
        { id: 'extension', url: 'https://example.com', tab: { windowId: -1 } },
        { id: 'extension', url: 'https://example.com', tab: { windowId: 1.5 } },
        { id: 'extension', url: 'https://example.com', tab: { windowId: NaN } },
    ])('rejects an untrusted context handoff before opening or storage: %j', sender => {
        const open = vi.fn(async () => undefined), { handler, session } = setup(open)
        const get = vi.spyOn(session, 'get'), set = vi.spyOn(session, 'set')
        expect(handler({ version: 1, type: 'workbench.handoff', surface: 'quick', windowId: 5, payload: { ...snapshot, text: 'A bank.', contextualLookup: { start: 2, end: 6 } } }, sender)).toBeUndefined()
        for (const fn of [open, get, set]) expect(fn).not.toHaveBeenCalled()
    })
    it.each([{ start: 1, end: 6 }, { start: 2, end: 40_001 }, { start: 0, end: 7 }])('rejects a malformed range before opening or storage: %j', contextualLookup => {
        const open = vi.fn(async () => undefined), { handler, session } = setup(open)
        const get = vi.spyOn(session, 'get'), set = vi.spyOn(session, 'set')
        expect(handler({ version: 1, type: 'workbench.handoff', payload: { ...snapshot, text: 'A bank.', contextualLookup } }, content)).toBeUndefined()
        for (const fn of [open, get, set]) expect(fn).not.toHaveBeenCalled()
    })
    it('opens the panel synchronously in the user gesture and acknowledges only a stored snapshot', async () => {
        const opened: number[] = []
        const { handler, session } = setup(async (id) => { opened.push(id) })
        const request = handler({ version: 1, type: 'workbench.handoff', windowId: 999, payload: snapshot }, content)
        expect(opened).toEqual([5])
        expect(await request).toEqual({ version: 1, type: 'ok' })
        expect(session.data[workbenchSessionKey(5)]).toMatchObject({ pending: { id: 'h1', snapshot } })
        expect(session.data[workbenchSessionKey(999)]).toBeUndefined()
    })

    it('opens synchronously, reads the queued session, validates the current frame, then acknowledges the actual write', async () => {
        const events: string[] = []
        const { handler, session, frames, createId, now } = setup(async () => { events.push('open') })
        const key = workbenchSessionKey(5)
        const previous = { schemaVersion: 2, draft: { ...snapshot, text: 'Existing draft' }, pending: { id: 'existing', createdAt: 1, snapshot } }
        session.data[key] = previous
        const reading = deferred<Record<string, unknown>>(), checking = deferred<PageFrameContext | undefined>(), storing = deferred<undefined>()
        vi.spyOn(session, 'get').mockImplementationOnce(() => { events.push('get'); return reading.promise })
        const check = vi.spyOn(frames, 'resolveSender').mockImplementationOnce(() => { events.push('frame'); return checking.promise })
        vi.spyOn(session, 'set').mockImplementationOnce(async items => { events.push('set'); await storing.promise; Object.assign(session.data, items) })
        const request = handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)
        let replied = false
        void request?.then(() => { replied = true })
        expect(events).toEqual(['open'])
        await vi.waitFor(() => expect(events).toEqual(['open', 'get']))
        reading.resolve({ [key]: previous })
        await vi.waitFor(() => expect(check).toHaveBeenCalledOnce())
        expect(check).toHaveBeenCalledWith(content, undefined, undefined)
        expect(createId).not.toHaveBeenCalled()
        expect(now).not.toHaveBeenCalled()
        checking.resolve(await fakeFrameContext().resolveSender(content))
        await vi.waitFor(() => expect(events).toEqual(['open', 'get', 'frame', 'set']))
        expect(replied).toBe(false)
        expect(createId).toHaveBeenCalledOnce()
        expect(now).toHaveBeenCalledOnce()
        expect(session.data[key]).toEqual(previous)
        storing.resolve(undefined)
        expect(await request).toEqual({ version: 1, type: 'ok' })
        expect(session.data[key]).toMatchObject({ draft: previous.draft, pending: { id: 'h1', snapshot } })
    })

    it('checks a queued handoff after an earlier save, preserving the latest draft and old pending when its document retired', async () => {
        const { handler, session, frames, createId, now } = setup()
        const key = workbenchSessionKey(5), otherKey = workbenchSessionKey(6)
        const previous = { schemaVersion: 2, draft: snapshot, pending: { id: 'old-pending', createdAt: 1, snapshot } }
        session.data[key] = previous
        session.data[otherKey] = { ...previous, draft: { ...snapshot, text: 'Other window' } }
        const other = structuredClone(session.data[otherKey])
        const saving = deferred<undefined>(), nativeSet = session.set.bind(session)
        const set = vi.spyOn(session, 'set').mockImplementationOnce(async items => { await saving.promise; await nativeSet(items) })
        const check = vi.spyOn(frames, 'resolveSender').mockResolvedValueOnce(undefined)
        const save = handler({ version: 1, type: 'workbench.session.save', windowId: 5, payload: { ...snapshot, text: 'Latest draft' } }, page)
        await vi.waitFor(() => expect(set).toHaveBeenCalledOnce())
        const handoff = handler({ version: 1, type: 'workbench.handoff', payload: { ...snapshot, text: 'Retired Quick' } }, content)
        await Promise.resolve()
        expect(check).not.toHaveBeenCalled()
        expect(createId).not.toHaveBeenCalled()
        saving.resolve(undefined)
        await save
        const latest = structuredClone(session.data[key])
        expect(await handoff).toMatchObject({ type: 'error', payload: { error: { code: 'UNKNOWN', reason: 'frame-context-unavailable', retryable: true } } })
        expect(check).toHaveBeenCalledWith(content, undefined, undefined)
        expect(set).toHaveBeenCalledOnce()
        expect(createId).not.toHaveBeenCalled()
        expect(now).not.toHaveBeenCalled()
        expect(session.data[key]).toEqual(latest)
        expect(session.data[key]).toMatchObject({ draft: { text: 'Latest draft' }, pending: { id: 'old-pending' } })
        expect(session.data[otherKey]).toEqual(other)
        expect(await handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)).toEqual({ version: 1, type: 'ok' })
        expect(session.data[key]).toMatchObject({ draft: { text: 'Latest draft' }, pending: { id: 'h1', snapshot } })
    })

    it('leaves another window usable while a handoff is blocked in its own session read', async () => {
        const { handler, session, frames, createId } = setup()
        const key = workbenchSessionKey(5)
        const previous = { schemaVersion: 2, draft: snapshot, pending: { id: 'previous', createdAt: 1, snapshot } }
        session.data[key] = previous
        const reading = deferred<Record<string, unknown>>()
        const get = vi.spyOn(session, 'get').mockImplementationOnce(() => reading.promise)
        const nativeResolve = frames.resolveSender.bind(frames)
        vi.spyOn(frames, 'resolveSender').mockImplementation(sender => sender.tab?.windowId === 5 ? Promise.resolve(undefined) : nativeResolve(sender))
        const first = handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)
        await vi.waitFor(() => expect(get).toHaveBeenCalledOnce())
        expect(await handler({ version: 1, type: 'workbench.handoff', payload: { ...snapshot, text: 'Other window' } }, { ...content, tab: { id: 2, windowId: 6 } })).toEqual({ version: 1, type: 'ok' })
        expect(session.data[workbenchSessionKey(6)]).toMatchObject({ pending: { id: 'h1', snapshot: { text: 'Other window' } } })
        reading.resolve({ [key]: previous })
        expect(await first).toMatchObject({ type: 'error', payload: { error: { reason: 'frame-context-unavailable' } } })
        expect(session.data[key]).toEqual(previous)
        expect(createId).toHaveBeenCalledOnce()
    })

    it.each(['invalid', 'rejected'] as const)('does not validate or write a handoff after an %s session read', async kind => {
        const { handler, session, frames, createId, now } = setup()
        const key = workbenchSessionKey(5)
        session.data[key] = kind === 'invalid' ? null : { schemaVersion: 2, draft: snapshot }
        const before = structuredClone(session.data)
        if (kind === 'rejected') vi.spyOn(session, 'get').mockRejectedValueOnce(new Error('private storage details'))
        const check = vi.spyOn(frames, 'resolveSender'), set = vi.spyOn(session, 'set')
        const result = await handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)
        expect(result).toMatchObject({ type: 'error', payload: { error: { reason: kind === 'invalid' ? 'workspace-unreadable' : 'handoff-failed' } } })
        expect(JSON.stringify(result)).not.toContain('private storage details')
        for (const fn of [check, set, createId, now]) expect(fn).not.toHaveBeenCalled()
        expect(session.data).toEqual(before)
    })

    it('keeps stored values and returns failure when the real set rejects, then releases the queue for an explicit retry', async () => {
        const { handler, session, frames } = setup()
        const key = workbenchSessionKey(5)
        session.data[key] = { schemaVersion: 2, draft: snapshot, pending: { id: 'previous', createdAt: 1, snapshot } }
        const before = structuredClone(session.data)
        const set = vi.spyOn(session, 'set').mockRejectedValueOnce(new Error('private platform details'))
        const check = vi.spyOn(frames, 'resolveSender')
        const result = await handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)
        expect(result).toMatchObject({ type: 'error', payload: { error: { reason: 'handoff-failed' } } })
        expect(JSON.stringify(result)).not.toContain('private platform details')
        expect(session.data).toEqual(before)
        expect(await handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)).toEqual({ version: 1, type: 'ok' })
        expect(session.data[key]).toMatchObject({ draft: snapshot, pending: { id: 'h2', snapshot } })
        expect(set).toHaveBeenCalledTimes(2)
        expect(check).toHaveBeenCalledTimes(2)
    })

    it('preserves the two-argument menu enqueue without adding a Quick frame guard', async () => {
        const { handler, session, frames } = setup()
        const check = vi.spyOn(frames, 'resolveSender')
        await handler.enqueueHandoff(5, snapshot)
        expect(check).not.toHaveBeenCalled()
        expect(session.data[workbenchSessionKey(5)]).toMatchObject({ pending: { id: 'h1', snapshot } })
    })

    it('reports a synchronous panel-open error before reading or validating a frame', async () => {
        const { handler, session, frames, createId } = setup(() => { throw new Error('private open details') })
        const get = vi.spyOn(session, 'get'), check = vi.spyOn(frames, 'resolveSender'), set = vi.spyOn(session, 'set')
        const result = await handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)
        expect(result).toMatchObject({ type: 'error', payload: { error: { reason: 'panel-open-failed' } } })
        expect(JSON.stringify(result)).not.toContain('private open details')
        for (const fn of [get, check, set, createId]) expect(fn).not.toHaveBeenCalled()
    })

    it('returns a safe error if panel opening fails, leaving storage unchanged', async () => {
        const { handler, session } = setup(async () => { throw new Error('private platform details') })
        const result = await handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)
        expect(result).toMatchObject({ type: 'error' })
        expect(JSON.stringify(result)).not.toContain('private platform details')
        expect(session.data).toEqual({})
    })

    it('rejects untrusted session reads/writes and spoofed senders', () => {
        const { handler } = setup()
        expect(handler({ version: 1, type: 'workbench.session.get', windowId: 5 }, content)).toBeUndefined()
        expect(handler({ version: 1, type: 'workbench.session.save', windowId: 5, payload: snapshot }, content)).toBeUndefined()
        expect(handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, { ...content, id: 'other' })).toBeUndefined()
        expect(handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, page)).toBeUndefined()
    })

    it('retains drafts and pending transfers in separate windows', async () => {
        const { handler } = setup()
        await handler({ version: 1, type: 'workbench.session.save', windowId: 5, payload: snapshot }, page)
        await handler({ version: 1, type: 'workbench.handoff', payload: { ...snapshot, text: 'Other window' } }, { ...content, tab: { id: 1, windowId: 6 } })
        expect(await handler({ version: 1, type: 'workbench.session.get', windowId: 5 }, page)).toMatchObject({ payload: { draft: snapshot } })
        const other = await handler({ version: 1, type: 'workbench.session.get', windowId: 6 }, page)
        expect(other).toMatchObject({ payload: { pending: { snapshot: { text: 'Other window' } } } })
        if (other?.type === 'workbench.session') expect(other.payload.draft).toBeUndefined()
    })

    it('a stale consume cannot clear a newer task', async () => {
        const { handler } = setup()
        await handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content)
        await handler({ version: 1, type: 'workbench.handoff', payload: { ...snapshot, text: 'New task' } }, content)
        expect(await handler({ version: 1, type: 'workbench.handoff.consume', windowId: 5, id: 'h1' }, page)).toMatchObject({ consumed: false, payload: { pending: { id: 'h2' } } })
        const result = await handler({ version: 1, type: 'workbench.handoff.consume', windowId: 5, id: 'h2' }, page)
        expect(result).toMatchObject({ consumed: true, payload: { draft: { outputRenderingFormat: 'inherit' as const, text: 'New task', status: 'cancelled' } } })
        if (result?.type === 'workbench.session') expect(result.payload.pending).toBeUndefined()
        expect(await handler({ version: 1, type: 'workbench.handoff.consume', windowId: 5, id: 'h2' }, page)).toMatchObject({ consumed: false })
    })

    it('concurrent draft and handoff writes preserve both values', async () => {
        const { handler } = setup()
        await Promise.all([
            handler({ version: 1, type: 'workbench.handoff', payload: snapshot }, content),
            handler({ version: 1, type: 'workbench.session.save', windowId: 5, payload: { ...snapshot, text: 'Existing draft' } }, page),
        ])
        expect(await handler({ version: 1, type: 'workbench.session.get', windowId: 5 }, page)).toMatchObject({ payload: {
            draft: { text: 'Existing draft' }, pending: { snapshot: { text: 'Hello' } },
        } })
    })

    it('projects workbench metadata without exposing secrets or prompting a provider', async () => {
        const opened: number[] = []
        const { handler } = setup(async (id) => { opened.push(id) })
        const response = await handler({ version: 1, type: 'workbench.settings.get' }, page)
        expect(response).toMatchObject({ type: 'workbench.settings', payload: { providers: [{ models: [{ id: 'gpt-4o-mini' }] }] } })
        expect(JSON.stringify(response)).not.toContain('sk-test-secret')
        expect(JSON.stringify(response)).not.toContain('api.example.com')
        expect(opened).toEqual([])
    })
})
