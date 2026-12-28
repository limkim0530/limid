import type { Frame, Page, Worker } from '@playwright/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeFrameTarget } from '../../e2e/fixtures/frame-context'

interface Row { frameId: number; documentId: string; url: string; documentLifecycle: string }
interface Target { tabId: number; frameId: number; documentId: string; windowId: number }
interface Lookup { tabId: number; frameId: number; documentId: string }
interface Input { pageUrl: string; frameUrl: string; isMain: boolean }

const pageUrl = 'https://fixture.example/page', frameUrl = 'https://fixture.example/child'
let page: Page, main: Frame, child: Frame, worker: Worker
let host: { closed: boolean; detached: boolean; foreign: boolean; newMain: boolean; pageUrl: string; frameUrl: string; afterRead?: () => void }
let snapshots: Map<number, Partial<Row>[] | null>, current: Map<number, Partial<Row> | null>
const withoutFrameId = ({ frameId: _frameId, ...row }: Row): Omit<Row, 'frameId'> => row
const rootRow = (): Row => ({ frameId: 0, documentId: 'root-current', url: pageUrl, documentLifecycle: 'active' })
const childRow = (): Row => ({ frameId: 3, documentId: 'child-current', url: frameUrl, documentLifecycle: 'active' })
const query = vi.fn(async () => [{ id: 7, windowId: 4 }, { id: 8, windowId: 4 }])
const getAllFrames = vi.fn(async ({ tabId }: { tabId: number }) => snapshots.get(tabId) ?? null)
const getFrame = vi.fn(async (lookup: Lookup) => current.get(lookup.frameId) ?? null)
const evaluate = vi.fn(async (run: (input: Input) => Promise<Target>, input: Input) => {
    const target = await run(input)
    host.afterRead?.()
    return target
})

beforeEach(() => {
    query.mockReset().mockResolvedValue([{ id: 7, windowId: 4 }, { id: 8, windowId: 4 }])
    getAllFrames.mockReset().mockImplementation(async ({ tabId }) => snapshots.get(tabId) ?? null)
    getFrame.mockReset().mockImplementation(async lookup => current.get(lookup.frameId) ?? null)
    evaluate.mockClear()
    host = { closed: false, detached: false, foreign: false, newMain: false, pageUrl, frameUrl }
    main = { url: () => host.pageUrl, page: () => page, isDetached: () => false } as unknown as Frame
    child = { url: () => host.frameUrl, page: () => host.foreign ? {} as Page : page, isDetached: () => host.detached } as unknown as Frame
    page = { url: () => host.pageUrl, mainFrame: () => host.newMain ? {} as Frame : main, isClosed: () => host.closed } as unknown as Page
    worker = { evaluate } as unknown as Worker
    snapshots = new Map([[7, [rootRow(), childRow()]], [8, [{ ...rootRow(), documentId: 'other-root', url: 'https://fixture.example/other' }]]])
    current = new Map([[0, withoutFrameId(rootRow())], [3, withoutFrameId(childRow())]])
    vi.stubGlobal('chrome', { tabs: { query }, webNavigation: { getAllFrames, getFrame } })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('shared nativeFrameTarget uses a unique current native document', () => {
    it('locates the exact child without a tab URL and accepts real getFrame responses without frameId', async () => {
        expect(await nativeFrameTarget(worker, page, child)).toEqual({ tabId: 7, windowId: 4, frameId: 3, documentId: 'child-current' })
        expect(getFrame.mock.calls.map(([lookup]) => lookup)).toEqual([
            { tabId: 7, frameId: 0, documentId: 'root-current' }, { tabId: 7, frameId: 3, documentId: 'child-current' },
        ])
    })
    it('keeps a main frame distinct from its same-URL child', async () => {
        host.frameUrl = pageUrl
        snapshots.set(7, [rootRow(), { ...childRow(), url: pageUrl }])
        current.set(3, { ...withoutFrameId(childRow()), url: pageUrl })
        expect(await nativeFrameTarget(worker, page, main)).toEqual({ tabId: 7, windowId: 4, frameId: 0, documentId: 'root-current' })
        expect(await nativeFrameTarget(worker, page, child)).toEqual({ tabId: 7, windowId: 4, frameId: 3, documentId: 'child-current' })
    })
    it.each([true, false])('refuses duplicate roots even when the second contains the target=%s', async containsTarget => {
        snapshots.set(8, [{ ...rootRow(), documentId: 'second-root' }, ...containsTarget ? [{ ...childRow(), documentId: 'second-child' }] : []])
        await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('exactly one active native root')
    })
    it.each(['no-root', 'inactive-root', 'null-snapshot'])('refuses %s rather than matching a target alone', async scenario => {
        if (scenario === 'no-root') snapshots.set(7, [childRow()])
        if (scenario === 'inactive-root') snapshots.set(7, [{ ...rootRow(), documentLifecycle: 'cached' }, childRow()])
        if (scenario === 'null-snapshot') snapshots.set(7, null)
        await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('exactly one active native root')
    })
    it.each(['missing', 'inactive', 'duplicate', 'blank-duplicate'])('refuses an ambiguous or absent %s target', async scenario => {
        const rows: Partial<Row>[] = [rootRow()]
        if (scenario === 'inactive') rows.push({ ...childRow(), documentLifecycle: 'cached' })
        if (scenario === 'duplicate' || scenario === 'blank-duplicate') {
            if (scenario === 'blank-duplicate') host.frameUrl = 'about:blank'
            rows.push({ ...childRow(), url: host.frameUrl }, { ...childRow(), frameId: 5, documentId: 'duplicate-child', url: host.frameUrl })
        }
        snapshots.set(7, rows)
        await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('exactly one active native target')
    })
    it('allows a closed unrelated tab to have no frame snapshot', async () => {
        snapshots.set(8, null)
        expect(await nativeFrameTarget(worker, page, child)).toEqual({ tabId: 7, windowId: 4, frameId: 3, documentId: 'child-current' })
    })
    it.each(['root-id', 'root-lifecycle', 'root-url', 'root-frame', 'target-id', 'target-frame', 'window-id', 'tab-id'])('refuses incomplete native %s identity', async missing => {
        const root: Partial<Row> = rootRow(), target: Partial<Row> = childRow()
        if (missing === 'root-id') delete root.documentId
        if (missing === 'root-lifecycle') delete root.documentLifecycle
        if (missing === 'root-url') delete root.url
        if (missing === 'root-frame') delete root.frameId
        if (missing === 'target-id') target.documentId = ''
        if (missing === 'target-frame') target.frameId = -1
        if (missing === 'window-id') query.mockResolvedValue([{ id: 7, windowId: Number.NaN }])
        if (missing === 'tab-id') query.mockResolvedValue([{ id: -1, windowId: 4 }])
        snapshots.set(7, [root, target])
        await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('identity is incomplete')
    })
    it.each(['tabs', 'other-tab-frames', 'current-frame'])('does not swallow a %s metadata failure to claim uniqueness', async source => {
        if (source === 'tabs') query.mockRejectedValue(new Error('native failure'))
        if (source === 'other-tab-frames') getAllFrames.mockImplementation(async ({ tabId }) => { if (tabId === 8) throw new Error('native failure'); return snapshots.get(tabId) ?? null })
        if (source === 'current-frame') getFrame.mockRejectedValue(new Error('native failure'))
        await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('read failed')
    })
    for (const [frameId, label] of [[0, 'root'], [3, 'target']] as const) {
        it.each(['null', 'id', 'url', 'lifecycle', 'missing-id', 'wrong-frame'])(`refuses a changed ${label} current %s`, async changed => {
            const row: Partial<Row> = { ...current.get(frameId) }
            if (changed === 'id') row.documentId = 'new-document'
            if (changed === 'url') row.url = 'https://fixture.example/changed'
            if (changed === 'lifecycle') row.documentLifecycle = 'cached'
            if (changed === 'missing-id') delete row.documentId
            if (changed === 'wrong-frame') row.frameId = 99
            current.set(frameId, changed === 'null' ? null : row)
            await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('native ' + label + ' document changed')
        })
    }
    it.each(['closed', 'detached', 'foreign'] as const)('rejects an initially %s Page or Frame', async changed => {
        host[changed] = true
        await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('Page or Frame')
        expect(evaluate).not.toHaveBeenCalled()
    })
    it.each(['closed', 'detached', 'foreign', 'newMain', 'page-url', 'frame-url'] as const)('rejects a host %s change before returning native IDs', async changed => {
        host.afterRead = () => {
            if (changed === 'page-url') host.pageUrl += '/changed'
            else if (changed === 'frame-url') host.frameUrl += '/changed'
            else host[changed] = true
        }
        await expect(nativeFrameTarget(worker, page, child)).rejects.toThrow('Page or Frame changed')
    })
    it('a new lookup uses fresh document IDs instead of caching a prior match', async () => {
        const before = await nativeFrameTarget(worker, page, child)
        const root = { ...rootRow(), documentId: 'root-reloaded' }, target = { ...childRow(), documentId: 'child-reloaded' }
        snapshots.set(7, [root, target]); current.set(0, withoutFrameId(root)); current.set(3, withoutFrameId(target))
        expect(await nativeFrameTarget(worker, page, child)).toEqual({ ...before, documentId: 'child-reloaded' })
        expect(getFrame.mock.calls.at(-2)?.[0].documentId).toBe('root-reloaded')
    })
})
