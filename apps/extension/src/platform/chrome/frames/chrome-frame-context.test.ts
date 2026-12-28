import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChromeFrameContext, isTrustedContentSender, MAX_FRAME_DEPTH, MAX_FRAME_METADATA, type FrameTarget, type FrameNavigationApi } from './chrome-frame-context'

const frame = (frameId: number, url: string, parentFrameId = -1) => ({ frameId, url, documentId: 'd' + String(frameId), parentFrameId,
    ...(parentFrameId >= 0 ? { parentDocumentId: 'd' + String(parentFrameId) } : {}), documentLifecycle: 'active', errorOccurred: false })
const root = frame(0, 'https://reader.example/book?x=1')
const child = frame(3, 'https://embed.example/article', 0)
const sender = { id: 'ext', tab: { id: 4, windowId: 1 }, frameId: 3, documentId: 'd3', url: child.url, origin: 'https://embed.example' }
function setup(frames: unknown = [root, child]) {
    const api: FrameNavigationApi = {
        getAllFrames: vi.fn(async () => frames),
        getFrame: vi.fn(async (target: FrameTarget) => {
            const row = (frames as typeof root[] | null)?.find(row => row.frameId === target.frameId)
            if (!row) return null
            const { frameId: _frameId, ...native } = row
            return native
        }),
    }
    return { api, reader: createChromeFrameContext(api, 'ext') }
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(accept => { resolve = accept }); return { promise, resolve } }
afterEach(() => vi.useRealTimers())

describe('native Chrome frame context', () => {
    it('proves current document ancestry, derives bounded policy paths and handles native getFrame without frameId', async () => {
        const { api, reader } = setup()
        expect(await reader.resolveSender(sender)).toEqual({ target: { tabId: 4, frameId: 3, documentId: 'd3' },
            documents: [{ tabId: 4, frameId: 0, documentId: 'd0' }, { tabId: 4, frameId: 3, documentId: 'd3' }],
            policyUrls: ['https://reader.example/book', 'https://embed.example/article'] })
        expect(api.getFrame).toHaveBeenCalledWith({ tabId: 4, frameId: 3, documentId: 'd3' })
    })
    it.each(['about:blank', 'about:srcdoc', 'about:blank#anchor', 'about:srcdoc#anchor'])('inherits %s only from the same nonopaque HTTP origin', async url => {
        const { reader } = setup([root, frame(2, 'about:srcdoc', 0), frame(3, url, 2)])
        const inherited = { ...sender, url, origin: 'https://reader.example' }
        expect((await reader.resolveSender(inherited))?.policyUrls).toEqual(['https://reader.example/book'])
        expect(await reader.resolveSender({ ...inherited, origin: 'https://other.example' })).toBeUndefined()
    })
    it.each([
        { id: 'other' }, { tab: undefined }, { tab: { id: -1 } }, { frameId: undefined }, { frameId: -1 }, { documentId: undefined }, { documentId: '' },
        { origin: undefined }, { origin: 'null' }, { origin: 'https://other.example' }, { url: 'data:text/html,hello' }, { url: 'blob:https://embed.example/id' },
        { url: 'file:///private' }, { url: 'about:blank?x=1' }, { url: 'chrome-extension://ext/options.html' }, { documentLifecycle: 'cached' },
    ])('rejects an invalid native sender before metadata reads: %j', async patch => {
        const { reader, api } = setup()
        expect(isTrustedContentSender({ ...sender, ...patch }, 'ext')).toBe(false)
        expect(await reader.resolveSender({ ...sender, ...patch })).toBeUndefined()
        expect(api.getAllFrames).not.toHaveBeenCalled()
    })
    it('uses the current Chrome SPA path, including when the injection URL or pathname hint is stale', async () => {
        const { reader } = setup([root, { ...child, url: 'https://embed.example/current?q=1#x' }])
        for (const path of ['/article', '/current', '/current?q=1', '/\\evil', '//evil.example', '/' + 'a'.repeat(4096)]) {
            expect((await reader.resolveSender(sender, path))?.policyUrls.at(-1)).toBe('https://embed.example/current')
        }
    })
    it.each([
        null, [], [root, { ...child, parentDocumentId: 'wrong' }], [root, { ...child, parentFrameId: 99 }],
        [root, child, { ...child, frameId: 4 }], [root, child, { ...child, documentId: 'new' }],
        [root, { ...child, documentLifecycle: 'cached' }], [root, { ...child, errorOccurred: true }],
        [{ ...root, parentFrameId: 3 }, child], [{ ...root, url: 'file:///root' }, child],
    ])('does not grant a context for malformed, unsupported, inactive or broken ancestry: %j', async frames => {
        expect(await setup(frames).reader.resolveSender(sender)).toBeUndefined()
    })
    it('refuses same-frame replacement both in the snapshot and at getFrame revalidation', async () => {
        expect(await setup([root, { ...child, documentId: 'new' }]).reader.resolveSender(sender)).toBeUndefined()
        const { reader, api } = setup()
        vi.mocked(api.getFrame).mockResolvedValue({ ...child, documentId: 'new' })
        expect(await reader.resolveSender(sender)).toBeUndefined()
    })
    it('limits snapshot capacity and root-inclusive depth without dropping an ancestor', async () => {
        const chain = Array.from({ length: MAX_FRAME_DEPTH }, (_, index) => frame(index, 'https://reader.example/path', index - 1))
        const target = { tabId: 4, frameId: MAX_FRAME_DEPTH - 1 }
        expect((await setup(chain).reader.resolveTarget(target))?.documents).toHaveLength(MAX_FRAME_DEPTH)
        expect(await setup([...chain, frame(MAX_FRAME_DEPTH, 'https://reader.example/path', MAX_FRAME_DEPTH - 1)]).reader.resolveTarget({ ...target, frameId: MAX_FRAME_DEPTH })).toBeUndefined()
        expect(await setup(Array.from({ length: MAX_FRAME_METADATA + 1 }, (_, index) => frame(index, 'https://reader.example', index ? 0 : -1))).reader.resolveTarget({ tabId: 4, frameId: 0 })).toBeUndefined()
    })
    it('accepts exact menu targets, rejects stale event URLs and never chooses a sibling', async () => {
        const { reader } = setup([root, child, frame(4, child.url, 0)])
        expect((await reader.resolveTarget({ tabId: 4, frameId: 3 }, child.url))?.target.documentId).toBe('d3')
        expect(await reader.resolveTarget({ tabId: 4, frameId: 3 }, root.url)).toBeUndefined()
        expect(await reader.resolveTarget({ tabId: 4, frameId: 3, documentId: 'd4' })).toBeUndefined()
        expect(await reader.resolveTarget({ tabId: 4, frameId: 99 })).toBeUndefined()
    })
    it('refreshes only current descendants, with no siblings or changed document itself', async () => {
        const { reader } = setup([root, child, frame(4, 'https://leaf.example/', 3), frame(7, 'https://sibling.example/', 0)])
        expect(await reader.descendants({ tabId: 4, frameId: 3, documentId: 'd3' })).toEqual([{ tabId: 4, frameId: 4, documentId: 'd4' }])
        expect(await reader.descendants({ tabId: 4, frameId: 3, documentId: 'old' })).toEqual([])
    })
    it.each(['sender', 'target', 'descendants'] as const)('waits however long Chrome takes to answer for a %s, without a timer', async kind => {
        vi.useFakeTimers()
        const { reader, api } = setup([root, child, frame(4, 'https://leaf.example/', 3)])
        const snapshot = deferred<unknown>(), current = deferred<unknown>()
        vi.mocked(api.getAllFrames).mockImplementationOnce(() => snapshot.promise)
        vi.mocked(api.getFrame).mockImplementationOnce(() => current.promise)
        const target = { tabId: 4, frameId: 3, documentId: 'd3' }
        const settled = vi.fn()
        const pending = kind === 'sender' ? reader.resolveSender(sender) : kind === 'target' ? reader.resolveTarget(target) : reader.descendants(target)
        void pending.then(settled)
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(3_600_000)
        expect(settled).not.toHaveBeenCalled()
        snapshot.resolve([root, child, frame(4, 'https://leaf.example/', 3)])
        await vi.advanceTimersByTimeAsync(3_600_000)
        if (kind === 'descendants') { expect(await pending).toEqual([{ tabId: 4, frameId: 4, documentId: 'd4' }]); return }
        expect(settled).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
        current.resolve(child)
        expect(await pending).toMatchObject({ target })
    })

    it.each(['snapshot', 'current frame'] as const)('stops on abort during %s, ignores the late answer and leaves the next request alone', async phase => {
        const { reader, api } = setup()
        const late = deferred<unknown>()
        if (phase === 'snapshot') vi.mocked(api.getAllFrames).mockImplementationOnce(() => late.promise)
        else vi.mocked(api.getFrame).mockImplementationOnce(() => late.promise)
        const controller = new AbortController()
        const remove = vi.spyOn(controller.signal, 'removeEventListener')
        const pending = reader.resolveSender(sender, undefined, controller.signal)
        await vi.waitFor(() => expect(phase === 'snapshot' ? api.getAllFrames : api.getFrame).toHaveBeenCalledOnce())
        controller.abort()
        expect(await pending).toBeUndefined()
        expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
        late.resolve(phase === 'snapshot' ? [root, child] : child)
        expect((await reader.resolveSender(sender))?.target.documentId).toBe('d3')
        expect(api.getFrame).toHaveBeenCalledTimes(phase === 'snapshot' ? 1 : 2)
    })

    it.each(['getAllFrames', 'getFrame'] as const)('reports no context when Chrome rejects %s', async method => {
        const { reader, api } = setup()
        vi.mocked(api[method]).mockRejectedValueOnce(new Error('No tab with id'))
        expect(await reader.resolveSender(sender)).toBeUndefined()
        expect((await reader.resolveSender(sender))?.target.documentId).toBe('d3')
    })

    it('does not read metadata for an already aborted request', async () => {
        const { reader, api } = setup()
        const controller = new AbortController()
        controller.abort()
        expect(await reader.resolveSender(sender, undefined, controller.signal)).toBeUndefined()
        expect(api.getAllFrames).not.toHaveBeenCalled()
    })

    it.each([
        { documentId: 'replacement' }, { frameId: 4 }, { url: root.url }, { parentFrameId: 9 }, { parentDocumentId: 'replacement-parent' },
        { documentLifecycle: 'cached' }, { errorOccurred: true },
    ])('still rejects a frame that changed while its snapshot was on the way: %j', async patch => {
        const { reader, api } = setup()
        vi.mocked(api.getFrame).mockResolvedValueOnce({ ...child, ...patch })
        expect(await reader.resolveSender(sender)).toBeUndefined()
    })

    it('authorizes no broken sender, ancestry, origin or capacity', async () => {
        const invalid = setup()
        expect(await invalid.reader.resolveSender({ ...sender, origin: 'null' })).toBeUndefined()
        expect(invalid.api.getAllFrames).not.toHaveBeenCalled()
        for (const frames of [
            [root, { ...child, documentId: 'replacement' }], [root, { ...child, parentDocumentId: 'replacement-parent' }],
            [{ ...root, url: 'file:///private' }, child], [root, frame(3, 'about:srcdoc', 0)],
            Array.from({ length: MAX_FRAME_METADATA + 1 }, (_, index) => frame(index, 'https://embed.example/', index ? 0 : -1)),
        ]) expect(await setup(frames).reader.resolveSender(sender)).toBeUndefined()
        const chain = Array.from({ length: MAX_FRAME_DEPTH + 1 }, (_, index) => frame(index, 'https://embed.example/path', index - 1))
        expect(await setup(chain).reader.resolveSender({ ...sender, frameId: MAX_FRAME_DEPTH, documentId: 'd' + String(MAX_FRAME_DEPTH) })).toBeUndefined()
    })
})
