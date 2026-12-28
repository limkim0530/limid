import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as FileSystem from 'node:fs'
import type * as ChildProcess from 'node:child_process'
import type * as NodeTimers from 'node:timers'
import { performance as nodePerformance } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { Frame, Page, TestInfo } from '@playwright/test'
import type { installPreparationObserver } from './native-preparation-diagnostics-observer'
import { preparationJson, withPreparationDiagnostics } from './native-preparation-diagnostics'
import { inspectPreparationWindow } from './native-quick-window'
import type { PreparationDocument, PreparationObserver, PreparationReport } from './native-preparation-diagnostics-types'

vi.mock('./native-quick-window', () => ({ inspectPreparationWindow: vi.fn() }))
vi.mock('node:child_process', async importOriginal => { const actual = await importOriginal<typeof ChildProcess>(), execFileSync = vi.fn(() => 'test-head\n'); return { ...actual, execFileSync, default: { ...actual, execFileSync } } })
vi.mock('node:fs', async importOriginal => { const actual = await importOriginal<typeof FileSystem>(), writeFileSync = vi.fn(actual.writeFileSync); return { ...actual, writeFileSync, default: { ...actual, writeFileSync } } })
vi.mock('node:timers', async importOriginal => {
    const actual = await importOriginal<typeof NodeTimers>()
    return { ...actual, setTimeout: (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => globalThis.setTimeout(callback, ms, ...args), clearTimeout: (...args: Parameters<typeof actual.clearTimeout>) => globalThis.clearTimeout(...args) }
})
const directories: string[] = [], observers: PreparationObserver[] = []
beforeEach(() => {
    vi.clearAllMocks(); vi.mocked(writeFileSync).mockReset()
    document.body.innerHTML = '<textarea id="ta">Before hello world after</textarea>'
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
})
afterEach(() => {
    for (const observer of observers.splice(0)) observer.dispose(observer.token)
    vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
    for (const directory of directories.splice(0)) {
        const path = resolve(directory), prefix = join(resolve(tmpdir()), 'limid-diagnostics-')
        if (!path.startsWith(prefix) || !path.startsWith(resolve(tmpdir()) + sep)) throw new Error('Unexpected diagnostic test directory')
        rmSync(path, { recursive: true, force: true })
    }
})
function harness(twoOwners = false) {
    const directory = mkdtempSync(join(tmpdir(), 'limid-diagnostics-')); directories.push(directory)
    const emitter = new EventEmitter(), handles: { evaluate: Mock<(fn: (observer: PreparationObserver, token: string) => unknown, token: string) => Promise<unknown>>; dispose: Mock<() => Promise<void>> }[] = []
    const evaluateHandle = vi.fn(async (install: typeof installPreparationObserver, options: Parameters<typeof installPreparationObserver>[0]) => {
        const observer = install(options); observers.push(observer)
        const handle = { evaluate: vi.fn(async (fn: (value: PreparationObserver, token: string) => unknown, token: string) => fn(observer, token)), dispose: vi.fn(async () => undefined) }
        handles.push(handle); return handle
    })
    const root = { page: () => page, isDetached: () => false, evaluateHandle } as unknown as Frame
    const target = twoOwners ? { page: () => page, isDetached: () => false, evaluateHandle } as unknown as Frame : root
    const screenshot = vi.fn(async () => Buffer.from('png')), attach = vi.fn(async (_name: string, _options: { path: string; contentType: string }) => undefined)
    const page: Page = Object.assign(emitter, { mainFrame: () => root, isClosed: () => false, screenshot, viewportSize: () => ({ width: 800, height: 600 }), context: () => ({ browser: () => ({ version: () => 'test-browser' }) }) }) as unknown as Page
    const info = { testId: 'test-id', title: 'test-title', status: 'passed', repeatEachIndex: 0, outputPath: (name: string) => join(directory, name), attach } as unknown as TestInfo
    const recorded = [{ completed: true, aborted: false, apiKey: 'secret-key', body: { text: 'secret-payload' } }]
    const options = { enabled: true, page, target, selector: '#ta' as const, testInfo: info, case: 'control-textarea' as const, origin: 'controlled' as const,
        expectedText: 'hello world', presentation: { language: 'en' as const, theme: 'light' as const }, requests: () => recorded,
        identity: vi.fn(async (frame: Frame) => ({ frameId: frame === root ? 0 : 2, documentId: frame === root ? 'original-root' : 'original-target', tabId: 1, windowId: 1 })) }
    const reports = () => readdirSync(directory).filter(file => file.endsWith('.json')).map(file => JSON.parse(readFileSync(join(directory, file), 'utf8')) as PreparationReport)
    return { options, handles, evaluateHandle, root, target, emitter, info, recorded, attach, screenshot, reports }
}

describe('bounded preparation controller', () => {
    it('defaults to disabled without handles, sampling, native inspection or attachments', async () => {
        const h = harness(), callback = vi.fn(async marker => { expect(marker).toBeUndefined(); return { original: true } }), sample = vi.spyOn(h.options, 'requests')
        const { enabled: _enabled, ...disabled } = h.options
        const result = await withPreparationDiagnostics(disabled, callback)
        expect(result).toBe(callback.mock.results[0]?.value instanceof Promise ? await callback.mock.results[0].value : undefined)
        expect(h.evaluateHandle).not.toHaveBeenCalled(); expect(sample).not.toHaveBeenCalled(); expect(h.attach).not.toHaveBeenCalled(); expect(inspectPreparationWindow).not.toHaveBeenCalled()
    })
    it.each([false, true])('deduplicates the root and target (twoOwners=%s), preserves return identity and projects only safe metadata', async twoOwners => {
        const h = harness(twoOwners), original = { result: 'original' }
        const result = await withPreparationDiagnostics({ ...h.options, inspectRegisteredWindow: true }, async marker => { marker?.mark('keyboard-selection-complete'); return original })
        const report = h.reports()[0]!
        expect(result).toBe(original); expect(h.evaluateHandle).toHaveBeenCalledTimes(twoOwners ? 2 : 1)
        expect(report.documents.map(owner => owner.status)).toEqual(twoOwners ? ['collected', 'collected'] : ['collected'])
        expect(report.documents.every(owner => owner.observation?.token === owner.token && owner.nativeIdentity.status === 'readable')).toBe(true)
        expect(h.handles.every(handle => handle.dispose.mock.calls.length === 1)).toBe(true)
        expect(report.focusMode).toEqual({ kind: 'playwright-context', emulated: true, source: 'launchPersistentContext' }); expect(inspectPreparationWindow).not.toHaveBeenCalled()
        expect(report.nativeWindow.reason).toBe('ordinary-context-has-no-native-owner'); expect(report.collectionStatus).toBe('partial')
        const json = JSON.stringify(report)
        for (const secret of ['hello world', 'secret-key', 'secret-payload']) expect(json).not.toContain(secret)
        expect(report.expected).toMatchObject({ length: 11, start: 7, end: 18 }); expect(report.expected.sha256).toHaveLength(64)
        expect(report.documents[0]?.observation?.initial.presentation.navigatorLanguage).toBe(navigator.language)
        expect(report.stageClock.source).toBe('node-performance'); expect(h.emitter.listenerCount('framenavigated')).toBe(0)
    })
    it.each([new Error('original secret error body'), 'arbitrary-secret', null])('keeps the original thrown value through installation, screenshot and attachment failures (%s)', async original => {
        const h = harness()
        h.evaluateHandle.mockRejectedValueOnce(new Error('install-secret'))
        h.screenshot.mockRejectedValueOnce(new Error('screenshot-secret')); h.attach.mockRejectedValueOnce(new Error('attachment-secret'))
        let caught: unknown = Symbol('not thrown')
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- Assert identity of arbitrary values thrown by the original callback.
        try { await withPreparationDiagnostics(h.options, async () => { throw original }) } catch (error) { caught = error }
        expect(caught).toBe(original)
        const report = h.reports()[0]!
        expect(report.outcome.status).toBe('failed'); expect(report.collectionStatus).toBe('partial')
        expect(report.toolErrors.some(error => error.stage === 'root:install')).toBe(true); expect(report.toolErrors.some(error => error.stage === 'attach')).toBe(true)
        expect(JSON.stringify(report)).not.toContain('secret')
    })
    it('does not replace a successful callback when collection, screenshot or disk publication fails', async () => {
        const h = harness(), original = { answer: true }
        await withPreparationDiagnostics(h.options, async () => { h.handles[0]!.evaluate.mockRejectedValueOnce(new Error('collect')); return original }).then(value => expect(value).toBe(original))
        expect(h.reports()[0]?.documents[0]?.status).toBe('unavailable')
        const second = harness()
        vi.mocked(writeFileSync).mockImplementationOnce(() => { throw new Error('disk') })
        expect(await withPreparationDiagnostics(second.options, async () => original)).toBe(original)
        expect(h.emitter.listenerCount('close')).toBe(0); expect(second.handles[0]!.dispose).toHaveBeenCalledOnce()
    })
    it('preserves Error identity and safe numeric timeout metadata after a readable failure screenshot', async () => {
        const h = harness(), original = new Error('Timed out 10000ms waiting for private body')
        await expect(withPreparationDiagnostics(h.options, async () => { throw original })).rejects.toBe(original)
        const report = h.reports()[0]!
        expect(report.outcome).toMatchObject({ status: 'failed', errorName: 'Error', actionTimeoutMs: 10000 })
        expect(report.screenshot.path).toMatch(/native-preparation-.*\.png$/); expect(report.screenshot.reason).toBeNull()
        expect(JSON.stringify(report)).not.toContain('private body')
    })
    it('retains the original Error when a requested screenshot fails on a still-readable Document', async () => {
        const h = harness(), original = new Error('original')
        h.screenshot.mockRejectedValueOnce(new Error('private screenshot failure'))
        await expect(withPreparationDiagnostics(h.options, async () => { throw original })).rejects.toBe(original)
        const report = h.reports()[0]!
        expect(h.screenshot).toHaveBeenCalledOnce(); expect(report.screenshot).toEqual({ path: null, reason: 'operation-failed' })
        expect(report.toolErrors.some(error => error.stage === 'screenshot')).toBe(true); expect(JSON.stringify(report)).not.toContain('private screenshot failure')
    })
    it.each(['detach', 'close', 'replace'] as const)('keeps original identity after %s and symmetrically releases handles', async kind => {
        const h = harness(true)
        await withPreparationDiagnostics(h.options, async () => {
            if (kind === 'detach') h.emitter.emit('framedetached', h.target)
            else if (kind === 'close') h.emitter.emit('close')
            else {
                document.open()
                // eslint-disable-next-line @typescript-eslint/no-deprecated -- Required same-realm replacement risk.
                document.write('<html><body><textarea id="ta">replacement-secret</textarea></body></html>'); document.close()
            }
        })
        const report = h.reports()[0]!, target = report.documents[1]!
        expect(target.status).toBe(kind === 'detach' ? 'detached' : kind === 'close' ? 'closed' : 'replaced')
        expect(target.observation?.final).toBeNull(); expect(target.nativeIdentity.value?.documentId).toBe('original-target')
        expect(JSON.stringify(report)).not.toContain('replacement-secret'); expect(h.handles.every(handle => handle.dispose.mock.calls.length === 1)).toBe(true)
    })
    it('rejects navigation during an asynchronous installation instead of adopting the new owner', async () => {
        const h = harness(), originalInstall = h.evaluateHandle.getMockImplementation()!
        h.evaluateHandle.mockImplementationOnce(async (...args) => { const handle = await originalInstall(...args); h.emitter.emit('framenavigated', h.root); return handle })
        await withPreparationDiagnostics(h.options, async () => undefined)
        await Promise.resolve()
        expect(h.reports()[0]?.documents[0]).toMatchObject({ status: 'replaced', observation: null, reason: 'navigation-during-original-owner-install' })
        expect(h.handles[0]?.dispose).toHaveBeenCalledOnce(); expect(h.options.identity).not.toHaveBeenCalled()
    })
    it('rejects a same-realm replacement while reading native identity, without adopting new metadata', async () => {
        const h = harness()
        h.options.identity.mockImplementationOnce(async () => {
            document.open()
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- Retire the original observer during the asynchronous identity read.
            document.write('<html><body>new document</body></html>'); document.close(); return { frameId: 0, documentId: 'new-document', tabId: 1, windowId: 1 }
        })
        await withPreparationDiagnostics(h.options, async () => undefined)
        expect(h.reports()[0]?.documents[0]).toMatchObject({ status: 'replaced', nativeIdentity: { status: 'unavailable', value: null } })
    })
    it.each(['handle', 'initial'] as const)('rejects late %s initialization, cleans the original resources and leaves the saved report unchanged', async phase => {
        const h = harness(), originalInstall = h.evaluateHandle.getMockImplementation()!
        let finishPending: (() => void) | undefined
        h.evaluateHandle.mockImplementationOnce(async (...args) => {
            const handle = await originalInstall(...args)
            if (phase === 'handle') return new Promise<typeof handle>(resolvePending => { finishPending = () => resolvePending(handle) })
            const data = observers.at(-1)!.initial
            handle.evaluate.mockImplementationOnce(() => new Promise(resolvePending => { finishPending = () => resolvePending({ current: true, data }) }))
            return handle
        })
        const original = { result: 'original' }
        expect(await withPreparationDiagnostics(h.options, async () => original)).toBe(original)
        const before = JSON.stringify(h.reports()[0])
        expect(h.reports()[0]?.documents[0]).toMatchObject({ status: 'unavailable', observation: null })
        finishPending!(); await new Promise<void>(resolvePending => setImmediate(resolvePending))
        expect(h.handles[0]!.dispose).toHaveBeenCalledOnce(); expect(JSON.stringify(h.reports()[0])).toBe(before)
        expect(observers.at(-1)!.ownsDocument(observers.at(-1)!.token)).toBe(false)
    })
    it('reports failed native owner verification as unavailable, retaining the original callback result', async () => {
        const h = harness(), original = { result: true }
        vi.mocked(inspectPreparationWindow).mockRejectedValueOnce(new Error('private native failure'))
        expect(await withPreparationDiagnostics({ ...h.options, nativePageActivity: true, inspectRegisteredWindow: true }, async () => original)).toBe(original)
        const report = h.reports()[0]!
        expect(report.nativeWindow).toMatchObject({ status: 'unavailable', initial: null, final: null }); expect(report.collectionStatus).toBe('partial')
        if (process.platform === 'win32') { expect(inspectPreparationWindow).toHaveBeenCalledOnce(); expect(report.toolErrors.some(error => error.stage === 'native-window-initial')).toBe(true) }
        else expect(report.nativeWindow.reason).toBe('unsupported-os')
        expect(JSON.stringify(report)).not.toContain('private native failure')
    })
    it('cuts off stalled collection and cleanup within two seconds, rejecting late resolve and reject without mutating disk', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
        vi.spyOn(nodePerformance, 'now').mockImplementation(() => performance.now())
        const h = harness(), original = new Error('original'), pending: { resolve: (value: PreparationDocument) => void; reject: (error: Error) => void }[] = []
        let rejectCleanup: ((error: Error) => void) | undefined
        const started = Date.now()
        const operation = withPreparationDiagnostics(h.options, async () => {
            h.handles[0]!.evaluate.mockImplementationOnce(() => new Promise<PreparationDocument>((resolvePending, reject) => pending.push({ resolve: resolvePending, reject })))
                .mockImplementationOnce(() => new Promise<void>((_resolvePending, reject) => { rejectCleanup = reject }))
            throw original
        })
        const rejected = expect(operation).rejects.toBe(original)
        await vi.runAllTimersAsync()
        await rejected
        expect(Date.now() - started).toBeLessThan(2100)
        const before = JSON.stringify(h.reports()[0])
        pending[0]!.resolve({ ...observers.at(-1)!.initial, status: 'collected', final: observers.at(-1)!.initial.initial })
        rejectCleanup!(new Error('late cleanup rejection')); await new Promise<void>(resolvePending => setImmediate(resolvePending))
        expect(JSON.stringify(h.reports()[0])).toBe(before)
        expect(h.reports()[0]?.toolErrors.some(error => error.reason === 'collection-budget-expired')).toBe(true)
        expect(h.handles[0]!.dispose).toHaveBeenCalledOnce()
    })
    it('records timed-out tests as partial without new reads, screenshots or extending their deadline', async () => {
        const h = harness(), original = new Error('Test timeout of 60000ms exceeded')
        await expect(withPreparationDiagnostics(h.options, async () => { h.info.status = 'timedOut'; throw original })).rejects.toBe(original)
        const report = h.reports()[0]!
        expect(report.outcome.testDeadlineReached).toBe(true); expect(report.documents[0]?.reason).toBe('original-test-deadline-reached')
        expect(report.screenshot.reason).toBe('original-test-deadline-reached'); expect(h.screenshot).not.toHaveBeenCalled()
        expect(report.documents[0]?.observation?.final).toBeNull()
    })
    it('bounds stages, errors, request projections and total JSON while retaining outcome and identities', async () => {
        const h = harness(true)
        await withPreparationDiagnostics(h.options, async marker => {
            for (let index = 0; index < 180; index++) { marker?.mark('keyboard-selection-complete'); document.querySelector('#ta')!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true })) }
            h.recorded.push(...Array.from({ length: 25 }, () => h.recorded[0]!))
        })
        const report = h.reports()[0]!, before = report.documents.map(owner => owner.token), outcome = { ...report.outcome }
        expect(report.stages.dropped).toBeGreaterThanOrEqual(54); expect(report.stages.events.length).toBeLessThanOrEqual(128)
        expect(report.stages.dropped + report.stages.events.length).toBe(182)
        expect(report.requests.final).toMatchObject({ total: 26, omitted: 10 }); expect(report.requests.final.records).toHaveLength(16)
        const json = preparationJson(report)
        expect(Buffer.byteLength(json)).toBeLessThanOrEqual(65536); expect(report.truncated).toBe(true)
        expect(report.documents.map(owner => owner.token)).toEqual(before); expect(report.outcome).toEqual(outcome)
        expect(report.documents.some(owner => (owner.observation?.timeline.dropped ?? 0) > 53)).toBe(true)
        expect(preparationJson(report)).toBe(json)
        const errors = harness()
        await withPreparationDiagnostics({ ...errors.options, requests: () => { throw new Error('private payload') } }, async marker => { for (let index = 0; index < 25; index++) marker?.mark('focus-check-start') })
        expect(errors.reports()[0]?.toolErrors).toHaveLength(16); expect(errors.reports()[0]?.toolErrorsDropped).toBeGreaterThan(0)
        expect(errors.reports()[0]?.requests.final).toMatchObject({ status: 'unavailable', total: null, reason: 'requests-read-failed' })
    })
    it('writes the report before path attachment and preserves attachment errors in the durable original', async () => {
        const h = harness()
        h.attach.mockImplementationOnce(async (_name, options) => { expect((JSON.parse(readFileSync(options.path, 'utf8')) as PreparationReport).diagnosticVersion).toBe(1); throw new Error('attach') })
        await withPreparationDiagnostics(h.options, async () => undefined)
        expect(h.reports()[0]?.toolErrors.some(error => error.stage === 'attach')).toBe(true)
    })
})
