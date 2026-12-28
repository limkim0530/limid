import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { performance as nodePerformance } from 'node:perf_hooks'
import { execFileSync } from 'node:child_process'
import type * as ChildProcess from 'node:child_process'
import type * as FileSystem from 'node:fs'
import type { Frame, Page, TestInfo } from '@playwright/test'
import { openFrameKernelReadOnly } from './frame-context'
import { withBlankFrameSelectionDiagnostics } from './frame-selection-diagnostics'
import type { DiagnosticDocument, DiagnosticObserver, DiagnosticSnapshot, DiagnosticKernelReader, SelectionDiagnosticMarker, SelectionDiagnosticReport } from './frame-selection-diagnostics-types'

vi.mock('./frame-context', () => ({ openFrameKernelReadOnly: vi.fn() }))
vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof ChildProcess>(), execFileSync = vi.fn(() => 'test-head\n')
    return { ...actual, execFileSync, default: { ...actual, execFileSync } }
})
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof FileSystem>()
    const writeFileSync = vi.fn(actual.writeFileSync)
    return { ...actual, writeFileSync, default: { ...actual, writeFileSync } }
})

const snapshot = (length = 0): DiagnosticSnapshot => ({ now: 1, documentElementConnected: true, focused: true, visibility: 'visible',
    selection: { collapsed: length === 0, length, rangeCount: length ? 1 : 0, anchor: { id: length ? 1 : null, label: 'fixture:text' }, anchorOffset: 0, focus: { id: length ? 1 : null, label: 'fixture:text' }, focusOffset: length },
    viewport: { scrollX: 0, scrollY: 0, width: 800, height: 600, visual: null }, rangeRects: [], targets: [], hosts: [] })
const tempPaths: string[] = []
beforeEach(() => { vi.clearAllMocks(); vi.mocked(writeFileSync).mockReset() })
afterEach(() => {
    vi.restoreAllMocks()
    for (const file of tempPaths.splice(0)) {
        const target = resolve(file)
        if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('limid-diagnostic-test-')) throw new Error('Unexpected test artifact root')
        rmSync(target, { recursive: true, force: true })
    }
})

async function setup() {
    // Recover the real write function after each deliberate failure, without mocking reads or artifact identity.
    const actual = await vi.importActual<typeof FileSystem>('node:fs')
    vi.mocked(writeFileSync).mockImplementation(actual.writeFileSync)
    const directory = mkdtempSync(join(tmpdir(), 'limid-diagnostic-test-')); tempPaths.push(directory)
    const emitter = new EventEmitter(), observers: DiagnosticObserver[] = [], readers: DiagnosticKernelReader[] = []
    const handles: { evaluate: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[] = []
    let isClosed = false, rootUrl = 'http://127.0.0.1:12345/frames', blankUrl = rootUrl + '#frame-blank', name = 'frame-blank', isDetached = false
    const evaluateHandle = vi.fn(async (_install: unknown, identity: { token: string; label: 'root' | 'blank' }) => {
        const initial: DiagnosticDocument = { ...identity, status: 'observing', missingReason: null, clock: { source: 'document-performance', timeOrigin: 100, eventTimeStampSource: 'event-timeStamp' },
            initial: snapshot(), final: null, timeline: { events: [], dropped: 0, firstSeq: null, lastSeq: null } }
        const observer: DiagnosticObserver = { token: identity.token, initial, ownsDocument: vi.fn(() => true), finish: vi.fn(() => ({ ...initial, status: 'collected' as const, final: snapshot(8) })), dispose: vi.fn() }
        const handle = { evaluate: vi.fn(async (fn: (value: DiagnosticObserver, argument?: string) => unknown, argument?: string) => fn(observer, argument)), dispose: vi.fn(async () => undefined) }
        observers.push(observer); handles.push(handle); return handle
    })
    const root = { url: () => rootUrl, name: () => '', parentFrame: () => null, page: () => page, isDetached: () => false, evaluateHandle } as unknown as Frame
    const blank = { url: () => blankUrl, name: () => name, parentFrame: () => root, page: () => page, isDetached: () => isDetached, evaluateHandle } as unknown as Frame
    const screenshot = vi.fn(async () => Buffer.from('png'))
    const page = Object.assign(emitter, { url: () => rootUrl, mainFrame: () => root, isClosed: () => isClosed, screenshot,
        context: () => ({ browser: () => ({ version: () => 'test-chromium' }) }), viewportSize: () => ({ width: 800, height: 600 }) }) as unknown as Page
    vi.mocked(openFrameKernelReadOnly).mockImplementation(async (_page, frame) => {
        const reader: DiagnosticKernelReader = { metadata: { frameId: frame === root ? 'root-frame' : 'blank-frame', loaderId: 'original-loader', contextId: readers.length + 1, contextUniqueId: 'original-world-' + String(readers.length) },
            initial: { status: 'readable', ready: true, enabled: true, reason: null }, read: vi.fn(async () => ({ status: 'readable' as const, ready: true, enabled: true, reason: null })), dispose: vi.fn(async () => undefined) }
        readers.push(reader); return reader
    })
    const attach = vi.fn(async () => undefined)
    const testInfo = { testId: 'original-test-id', title: 'original blank test', repeatEachIndex: 2, status: 'passed', timeout: 60_000,
        outputPath: (...parts: string[]) => join(directory, ...parts), attach } as unknown as TestInfo
    const options = { enabled: true, page, frame: blank, extensionId: 'extension-id', testInfo, origin: 'natural' as const, expectedText: 'do-not-serialize-selected-body', presentation: { language: 'en' as const, theme: 'system' as const } }
    const files = () => readdirSync(directory).filter(file => file.endsWith('.json')).map(file => join(directory, file))
    const reports = () => files().map(file => JSON.parse(readFileSync(file, 'utf8')) as SelectionDiagnosticReport)
    return { options, emitter, observers, readers, handles, root, blank, page, testInfo, evaluateHandle, screenshot, files, reports, attach,
        close: () => { isClosed = true; emitter.emit('close') }, detach: () => { isDetached = true; emitter.emit('framedetached', blank) },
        navigate: () => emitter.emit('framenavigated', blank), wrongName: () => { name = 'frame-same' },
        wrongUrl: () => { blankUrl = 'http://unrelated.example/frames#frame-blank'; rootUrl = 'http://unrelated.example/frames' } }
}

describe('blank selection diagnostic callback and publication ownership', () => {
    it.each(['off', 'wrong-name', 'wrong-url', 'detached'] as const)('runs the original callback without ANY diagnostic resources when %s', async condition => {
        const fake = await setup(), value = { original: 'identity' }
        if (condition === 'wrong-name') fake.wrongName()
        if (condition === 'wrong-url') fake.wrongUrl()
        if (condition === 'detached') fake.detach()
        const action = vi.fn(async (marker?: SelectionDiagnosticMarker) => { expect(marker).toBeUndefined(); return value })
        const options = condition === 'off' ? { ...fake.options, enabled: false } : fake.options
        expect(await withBlankFrameSelectionDiagnostics(options, action)).toBe(value)
        expect(action).toHaveBeenCalledTimes(1); expect(fake.evaluateHandle).not.toHaveBeenCalled(); expect(openFrameKernelReadOnly).not.toHaveBeenCalled()
        expect(execFileSync).not.toHaveBeenCalled(); expect(writeFileSync).not.toHaveBeenCalled(); expect(fake.attach).not.toHaveBeenCalled()
        expect(fake.emitter.eventNames()).toEqual([])
    })

    it('returns the exact T, writes separate reports per handle, bounds marks and ignores late marks', async () => {
        const fake = await setup(), value = { privateResult: 'must-not-enter-report' }
        let retainedMarker: SelectionDiagnosticMarker | undefined
        const action = vi.fn(async (marker?: SelectionDiagnosticMarker) => { retainedMarker = marker; for (let index = 0; index < 40; index++) marker?.mark('pointer-start'); return value })
        expect(await withBlankFrameSelectionDiagnostics(fake.options, action)).toBe(value)
        const report = fake.reports()[0]!
        expect(report).toMatchObject({ diagnosticVersion: 1, testId: 'original-test-id', repeatEachIndex: 2, origin: 'natural', git: 'test-head', browser: 'test-chromium', outcome: { status: 'passed' }, stages: { dropped: 10, firstSeq: 11, lastSeq: 42 } })
        expect(report.stages.events).toHaveLength(32); expect(report.stageClock.source).toBe('node-performance')
        expect(report.documents.map(owner => owner.observation!.token)).toEqual([report.runId + ':root', report.runId + ':blank'])
        expect(report.expectedSelection.length).toBe(30); expect(report.expectedSelection.sha256).toMatch(/^[a-f0-9]{64}$/)
        const before = readFileSync(fake.files()[0]!); retainedMarker?.mark('scroll-start')
        expect(readFileSync(fake.files()[0]!)).toEqual(before)
        expect(before.toString()).not.toContain(fake.options.expectedText); expect(before.toString()).not.toContain(value.privateResult)
        expect(report.toolErrors).toEqual([]); expect(fake.emitter.eventNames()).toEqual([])
        await withBlankFrameSelectionDiagnostics(fake.options, async () => value)
        expect(new Set(fake.files()).size).toBe(2); expect(new Set(fake.reports().map(item => item.runId)).size).toBe(2)
        expect(fake.readers.every(reader => vi.mocked(reader.dispose).mock.calls.length === 1)).toBe(true)
        expect(fake.observers.every(observer => vi.mocked(observer.dispose).mock.calls.length === 1)).toBe(true)
    })

    it('rethrows the exact original error even when collect, screenshot, detach and attach fail', async () => {
        const fake = await setup(), original = new Error('locator.click: Timeout 10000ms exceeded. private-body-not-for-json')
        const action = vi.fn(async () => {
            vi.mocked(fake.observers[0]!.finish).mockImplementation(() => { throw new Error('controlled collect failure') })
            vi.mocked(fake.readers[0]!.dispose).mockRejectedValue(new Error('controlled detach failure'))
            fake.screenshot.mockRejectedValue(new Error('controlled screenshot failure'))
            fake.attach.mockRejectedValue(new Error('controlled attach failure'))
            throw original
        })
        await expect(withBlankFrameSelectionDiagnostics(fake.options, action)).rejects.toBe(original)
        expect(action).toHaveBeenCalledTimes(1)
        const report = fake.reports()[0]!
        expect(report.outcome).toEqual({ status: 'failed', errorName: 'Error', actionTimeoutMs: 10000 })
        expect(report.toolErrors.map(error => error.stage)).toEqual(expect.arrayContaining(['root:collect', 'root:kernel-detach', 'screenshot', 'attach']))
        expect(report.documents[0]).toMatchObject({ status: 'unavailable', missingReason: 'operation-failed', observation: { final: null } })
        expect(readFileSync(fake.files()[0]!, 'utf8')).not.toContain('private-body-not-for-json')
        expect(fake.emitter.eventNames()).toEqual([])
    })

    it('records partial installation and still runs the original callback exactly once', async () => {
        const fake = await setup(), original = new Error('original action')
        fake.evaluateHandle.mockRejectedValueOnce(new Error('root installation unavailable'))
        const action = vi.fn(async () => { throw original })
        await expect(withBlankFrameSelectionDiagnostics(fake.options, action)).rejects.toBe(original)
        expect(action).toHaveBeenCalledTimes(1)
        expect(fake.reports()[0]!.documents[0]).toMatchObject({ status: 'unavailable', missingReason: 'observer-install-failed', observation: null })
        expect(fake.reports()[0]!.toolErrors.map(error => error.stage)).toContain('root:install')
        expect(fake.handles.every(handle => handle.dispose.mock.calls.length === 1)).toBe(true)
        expect(fake.emitter.eventNames()).toEqual([])
    })

    it.each(['navigate', 'detach', 'close'] as const)('keeps original identity and explicit partial data on %s', async transition => {
        const fake = await setup()
        await withBlankFrameSelectionDiagnostics(fake.options, async () => { fake[transition](); return 'original' })
        const report = fake.reports()[0]!, blank = report.documents.find(owner => owner.label === 'blank')!
        expect(blank.status).toBe(transition === 'navigate' ? 'replaced' : transition === 'detach' ? 'detached' : 'closed')
        expect(blank.missingReason).not.toBeNull(); expect(blank.kernel.metadata!.contextUniqueId).toContain('original-world')
        expect(blank.kernel.final.status).toBe('unavailable'); expect(fake.readers[1]!.read).not.toHaveBeenCalled()
        expect(fake.evaluateHandle).toHaveBeenCalledTimes(2); expect(openFrameKernelReadOnly).toHaveBeenCalledTimes(2)
        expect(fake.emitter.eventNames()).toEqual([])
    })

    it('returns within the 2s post-action budget, cleans resources and refuses a late collector result', async () => {
        const fake = await setup(), original = new Error('original callback failed')
        let release: ((data: DiagnosticDocument) => void) | undefined
        const pending = new Promise<DiagnosticDocument>(resolve => { release = resolve })
        const start = nodePerformance.now()
        await expect(withBlankFrameSelectionDiagnostics(fake.options, async () => {
            vi.mocked(fake.observers[1]!.finish).mockReturnValue(pending as unknown as DiagnosticDocument)
            throw original
        })).rejects.toBe(original)
        expect(nodePerformance.now() - start).toBeLessThan(2000)
        const before = readFileSync(fake.files()[0]!), report = fake.reports()[0]!
        expect(report.documents[1]).toMatchObject({ status: 'unavailable', missingReason: 'post-action-budget-expired', observation: { final: null } })
        expect(fake.readers[1]!.dispose).toHaveBeenCalledTimes(1); expect(fake.observers[1]!.dispose).toHaveBeenCalledTimes(1)
        release!({ ...fake.observers[1]!.initial, final: snapshot(9999), status: 'collected' }); await Promise.resolve(); await Promise.resolve()
        expect(readFileSync(fake.files()[0]!)).toEqual(before); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('keeps publication failure separate from the original action and leaves no false attachment', async () => {
        const fake = await setup(), original = new Error('original failure')
        vi.mocked(writeFileSync).mockImplementation(() => { throw new Error('controlled write failure') })
        await expect(withBlankFrameSelectionDiagnostics(fake.options, async () => { throw original })).rejects.toBe(original)
        expect(fake.files()).toEqual([]); expect(fake.attach).not.toHaveBeenCalled()
        expect(fake.emitter.eventNames()).toEqual([]); expect(fake.readers.every(reader => vi.mocked(reader.dispose).mock.calls.length === 1)).toBe(true)
    })

    it('does not read a same-realm replacement Kernel after the document observer retires', async () => {
        const fake = await setup()
        await withBlankFrameSelectionDiagnostics(fake.options, async () => {
            vi.mocked(fake.observers[1]!.finish).mockReturnValue({ ...fake.observers[1]!.initial, status: 'replaced', missingReason: 'original-document-or-documentElement-replaced' })
        })
        const blank = fake.reports()[0]!.documents[1]!
        expect(blank.status).toBe('replaced'); expect(blank.kernel.final.status).toBe('unavailable')
        expect(fake.readers[1]!.read).not.toHaveBeenCalled(); expect(fake.reports()[0]!.toolErrors).toEqual([])
    })

    it('keeps an already expired original test deadline explicit and only cleans original resources', async () => {
        const fake = await setup(), original = new Error('Test timeout of 60000ms exceeded')
        await expect(withBlankFrameSelectionDiagnostics(fake.options, async () => { fake.testInfo.status = 'timedOut'; throw original })).rejects.toBe(original)
        const report = fake.reports()[0]!
        expect(report.documents.every(owner => owner.missingReason === 'original-test-deadline-reached' && owner.observation!.final === null)).toBe(true)
        expect(fake.observers.every(observer => vi.mocked(observer.finish).mock.calls.length === 0 && vi.mocked(observer.dispose).mock.calls.length === 1)).toBe(true)
        expect(fake.readers.every(reader => vi.mocked(reader.read).mock.calls.length === 0 && vi.mocked(reader.dispose).mock.calls.length === 1)).toBe(true)
        expect(fake.screenshot).not.toHaveBeenCalled(); expect(report.screenshot.missingReason).toBe('original-test-deadline-reached')
    })

    it('enforces the 512KiB JSON limit and accounts for every extra event eviction', async () => {
        const fake = await setup()
        await withBlankFrameSelectionDiagnostics(fake.options, async () => {
            for (const observer of fake.observers) {
                const denseStyles = { display: 'x'.repeat(80), visibility: 'x'.repeat(80), opacity: 'x'.repeat(80), position: 'x'.repeat(80), left: 'x'.repeat(80), top: 'x'.repeat(80), width: 'x'.repeat(80), height: 'x'.repeat(80), transform: 'x'.repeat(80) }
                const events = Array.from({ length: 256 }, (_, index) => ({ seq: index + 1, now: index, eventTimeStamp: null, type: 'host-attribute', trusted: null, target: { id: 1, label: 'limid-trigger' },
                    selection: snapshot(8).selection, viewport: snapshot().viewport, pointer: null, persisted: null, host: { node: { id: 1, label: 'limid-trigger' }, connected: true, hidden: false, inline: denseStyles }, attribute: 'style' as const }))
                vi.mocked(observer.finish).mockReturnValue({ ...observer.initial, status: 'collected', final: snapshot(), timeline: { events, dropped: 0, firstSeq: 1, lastSeq: 256 } })
            }
        })
        const report = fake.reports()[0]!
        expect(readFileSync(fake.files()[0]!).length).toBeLessThanOrEqual(512 * 1024)
        expect(report.documents.some(owner => owner.observation!.timeline.dropped > 0)).toBe(true)
        for (const owner of report.documents) {
            const timeline = owner.observation!.timeline
            expect(timeline.events.length + timeline.dropped).toBe(256)
            expect(timeline.firstSeq).toBe(timeline.dropped + 1); expect(timeline.lastSeq).toBe(256)
        }
    })

    it('does not adopt late Kernel metadata returned after the original frame navigates', async () => {
        const fake = await setup(), implementation = vi.mocked(openFrameKernelReadOnly).getMockImplementation()!, value = { original: true }
        vi.mocked(openFrameKernelReadOnly).mockImplementation(async (page, frame, extensionId, ownsDocument) => {
            const reader = await implementation(page, frame, extensionId, ownsDocument)
            if (frame === fake.blank) { fake.navigate(); reader.metadata.contextUniqueId = 'new-document-must-not-be-adopted' }
            return reader
        })
        const action = vi.fn(async () => value)
        expect(await withBlankFrameSelectionDiagnostics(fake.options, action)).toBe(value)
        const blank = fake.reports()[0]!.documents[1]!
        expect(blank.status).toBe('replaced'); expect(blank.kernel.metadata).toBeNull(); expect(blank.kernel.initial.status).toBe('unavailable')
        expect(readFileSync(fake.files()[0]!, 'utf8')).not.toContain('new-document-must-not-be-adopted')
        expect(action).toHaveBeenCalledTimes(1); expect(fake.readers[1]!.dispose).toHaveBeenCalledTimes(1)
    })
})
