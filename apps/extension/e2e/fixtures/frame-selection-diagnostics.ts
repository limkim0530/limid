import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { performance as nodePerformance } from 'node:perf_hooks'
import { clearTimeout as clearNodeTimeout, setTimeout as setNodeTimeout } from 'node:timers'
import type { Frame, JSHandle, Page, TestInfo } from '@playwright/test'
import { openFrameKernelReadOnly } from './frame-context'
import { installFrameSelectionObserver } from './frame-selection-diagnostics-observer'
import type { DiagnosticDocument, DiagnosticDocumentLabel, DiagnosticDocumentStatus, DiagnosticKernelReader, DiagnosticKernelState, DiagnosticObserver,
    SelectionDiagnosticMarker, SelectionDiagnosticReport, SelectionPhase } from './frame-selection-diagnostics-types'

interface DiagnosticOptions {
    enabled?: boolean; page: Page; frame: Frame; extensionId: string; testInfo: TestInfo
    origin: 'natural' | 'controlled'; expectedText: string
    presentation: { language: 'auto' | 'en' | 'zh-CN'; theme: 'system' | 'light' | 'dark' }
    screenshot?: 'failure' | 'always'
}
interface Owner {
    label: DiagnosticDocumentLabel; frame: Frame; token: string; status: DiagnosticDocumentStatus; missingReason: string | null
    observer: JSHandle<DiagnosticObserver> | null; reader: DiagnosticKernelReader | null; observation: DiagnosticDocument | null
    kernel: SelectionDiagnosticReport['documents'][number]['kernel']
}
const unavailable = (reason: string): DiagnosticKernelState => ({ status: 'unavailable', ready: null, enabled: null, reason })
const phases: readonly SelectionPhase[] = ['start', 'scroll-start', 'scroll-complete', 'pointer-start', 'pointer-complete', 'selection-confirmed', 'trigger-click-start', 'card-visible', 'end']

function diagnosticJson(report: SelectionDiagnosticReport): string {
    let json = JSON.stringify(report) + '\n'
    // Account for EVERY eviction, including the report-wide cap, without losing event order.
    while (Buffer.byteLength(json) > 512 * 1024) {
        const timeline = report.documents.map(owner => owner.observation?.timeline).find(value => value?.events.length)
        if (!timeline) throw new Error('Diagnostic non-event metadata exceeded its size limit')
        const evicted = Math.max(1, Math.ceil(timeline.events.length / 4))
        timeline.events.splice(0, evicted); timeline.dropped += evicted; timeline.firstSeq = timeline.events[0]?.seq ?? null; timeline.lastSeq = timeline.events.at(-1)?.seq ?? null
        json = JSON.stringify(report) + '\n'
    }
    return json
}

function fixtureTarget(page: Page, frame: Frame): SelectionDiagnosticReport['fixture'] | null {
    if (page.isClosed() || frame.isDetached() || frame.page() !== page || frame.parentFrame() !== page.mainFrame() || frame.name() !== 'frame-blank') return null
    const root = page.url()
    if (!/^http:\/\/127\.0\.0\.1:\d+\/frames$/.test(root)) return null
    if (frame.url() === root + '#frame-blank') return { root, blank: 'inherited-parent' }
    if (frame.url() === 'about:blank#frame-blank') return { root, blank: 'about-blank' }
    return null
}

/** Opt-in evidence around the ORIGINAL callback. Tool failures never replace its return value or thrown object. */
export async function withBlankFrameSelectionDiagnostics<T>(options: DiagnosticOptions, run: (marker?: SelectionDiagnosticMarker) => Promise<T>): Promise<T> {
    if (options.enabled !== true) return run()
    const fixture = fixtureTarget(options.page, options.frame)
    if (!fixture) return run()
    const { page, frame, extensionId, testInfo } = options, runId = randomUUID(), startedAt = new Date().toISOString()
    const stages: SelectionDiagnosticReport['stages'] = { events: [], dropped: 0, firstSeq: null, lastSeq: null }
    let stageSeq = 0, marking = true, acceptingKernelCallbacks = true
    const marker: SelectionDiagnosticMarker = { mark(phase) {
        if (!marking || !phases.includes(phase)) return
        stages.events.push({ seq: ++stageSeq, phase, now: nodePerformance.now() })
        if (stages.events.length > 32) { stages.events.shift(); stages.dropped++ }
        stages.firstSeq = stages.events[0]?.seq ?? null; stages.lastSeq = stages.events.at(-1)?.seq ?? null
    } }
    const toolErrors: SelectionDiagnosticReport['toolErrors'] = []
    const errorName = (error: unknown): string => error instanceof Error ? error.name.slice(0, 80) : 'NonErrorThrown'
    const toolError = (stage: string, error: unknown, reason = 'operation-failed'): void => { toolErrors.push({ stage, name: errorName(error), reason }) }
    let git: string | null = null, browser: string | null = null
    try { git = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true, timeout: 1000 }).trim() }
    catch (error) { toolError('git-metadata', error) }
    try { browser = page.context().browser()?.version() ?? null }
    catch (error) { toolError('browser-metadata', error) }
    const owners: Owner[] = ([['root', page.mainFrame()], ['blank', frame]] as const).map(([label, ownedFrame]) => ({ label, frame: ownedFrame, token: runId + ':' + label,
        status: 'observing', missingReason: null, observer: null, reader: null, observation: null,
        kernel: { metadata: null, initial: unavailable('not-installed'), final: unavailable('not-collected') } }))
    const retire = (owner: Owner, status: DiagnosticDocumentStatus, reason: string): void => {
        if (owner.status !== 'observing' && owner.status !== 'collected') return
        owner.status = status; owner.missingReason = reason
    }
    const navigated = (changed: Frame): void => {
        for (const owner of owners) if (owner.frame === changed || changed === owners[0]?.frame) retire(owner, 'replaced', 'original-frame-navigated')
    }
    const detached = (changed: Frame): void => { for (const owner of owners) if (owner.frame === changed) retire(owner, 'detached', 'original-frame-detached') }
    const closed = (): void => { for (const owner of owners) retire(owner, 'closed', 'original-page-closed') }
    page.on('framenavigated', navigated); page.on('framedetached', detached); page.on('close', closed)
    let result: T | undefined, originalError: unknown, failed = false
    let ran = false
    let report: SelectionDiagnosticReport | undefined
    try {
        await Promise.all(owners.map(async owner => {
            try {
                if (owner.status !== 'observing') return
                owner.observer = await owner.frame.evaluateHandle(installFrameSelectionObserver, { token: owner.token, label: owner.label })
                const initial = await owner.observer.evaluate(observer => observer.initial)
                if (initial.token !== owner.token || initial.label !== owner.label) throw new Error('Incorrect observer owner')
                owner.observation = initial
            } catch (error) { retire(owner, 'unavailable', 'observer-install-failed'); toolError(owner.label + ':install', error) }
            try {
                if (owner.status !== 'observing') return
                const ownsDocument = async (): Promise<boolean> => {
                    if (!acceptingKernelCallbacks || owner.status !== 'observing' && owner.status !== 'collected' || !owner.observer) return false
                    const owns = await owner.observer.evaluate((observer, token) => observer.ownsDocument(token), owner.token)
                    if (!acceptingKernelCallbacks) return false
                    if (!owns || owner.status !== 'observing' && owner.status !== 'collected') { retire(owner, 'replaced', 'original-document-retired-during-kernel-read'); return false }
                    return true
                }
                owner.reader = await openFrameKernelReadOnly(page, owner.frame, extensionId, ownsDocument, (stage, error) => { if (acceptingKernelCallbacks) toolError(owner.label + ':kernel-' + stage, error) })
                if (!await ownsDocument()) { owner.kernel.initial = unavailable(owner.missingReason ?? 'original-document-retired-during-kernel-install'); return }
                owner.kernel.metadata = owner.reader.metadata; owner.kernel.initial = owner.reader.initial
            } catch (error) { owner.kernel.initial = unavailable('kernel-install-failed'); toolError(owner.label + ':kernel-install', error) }
        }))
        marker.mark('start')
        ran = true
        try { result = await run(marker) }
        catch (error) { originalError = error; failed = true }
        marker.mark('end'); marking = false
    } catch (error) {
        // Installation bookkeeping also must not suppress the original action.
        toolError('install-bookkeeping', error)
        if (!ran) {
            marker.mark('start')
            try { result = await run(marker) }
            catch (actionError) { originalError = actionError; failed = true }
        }
        marker.mark('end'); marking = false
    } finally {
        const collectionStart = nodePerformance.now(), deadline = collectionStart + 2000
        const originalDeadlineReached = testInfo.status === 'timedOut'
        if (originalDeadlineReached) for (const owner of owners) retire(owner, 'unavailable', 'original-test-deadline-reached')
        type Attempt<V> = { ok: true; value: V } | { ok: false; reason: string }
        const attempt = async <V>(stage: string, operation: () => Promise<V>, until = deadline): Promise<Attempt<V>> => {
            const remaining = Math.min(deadline, until) - nodePerformance.now()
            if (remaining <= 0) { toolError(stage, new Error('Budget expired'), 'post-action-budget-expired'); return { ok: false, reason: 'post-action-budget-expired' } }
            let timer: ReturnType<typeof setNodeTimeout> | undefined
            try {
                const timeout = new Promise<Attempt<V>>(resolve => { timer = setNodeTimeout(() => resolve({ ok: false, reason: 'post-action-budget-expired' }), remaining) })
                const work = Promise.resolve().then(operation).then(value => ({ ok: true as const, value }))
                const outcome = await Promise.race([work, timeout])
                if (!outcome.ok) toolError(stage, new Error('Budget expired'), outcome.reason)
                return outcome
            } catch (error) { toolError(stage, error); return { ok: false, reason: 'operation-failed' } }
            finally { if (timer !== undefined) clearNodeTimeout(timer) }
        }
        try {
            // Reserve time for symmetric cleanup and publishing. Late reads have no assignment continuation.
            await Promise.all(owners.map(owner =>
                (async () => {
                    if (!owner.observer || originalDeadlineReached) return
                    const collected = await attempt(owner.label + ':collect', () => owner.observer!.evaluate((observer, token) => observer.finish(token), owner.token), collectionStart + 1200)
                    if (collected.ok && collected.value.token === owner.token && collected.value.label === owner.label) {
                        owner.observation = collected.value
                        if (owner.status === 'observing') { owner.status = collected.value.status; owner.missingReason = collected.value.missingReason }
                    } else if (owner.status === 'observing') retire(owner, 'unavailable', collected.ok ? 'incorrect-collected-owner' : collected.reason)
                })(),
            ))
            // Document identity is a dependency: document.open may preserve a realm/context ID.
            await Promise.all(owners.map(owner =>
                (async () => {
                    if (!owner.reader || owner.status !== 'collected') { owner.kernel.final = unavailable(owner.missingReason ?? 'original-document-unavailable'); return }
                    const read = await attempt(owner.label + ':kernel-read', () => owner.reader!.read(), collectionStart + 1200)
                    owner.kernel.final = read.ok ? read.value : unavailable(read.reason)
                })(),
            ))
            await Promise.all(owners.flatMap(owner => {
                const work: Promise<unknown>[] = []
                if (owner.observer) {
                    const handle = owner.observer
                    const dispose = async (): Promise<void> => { try { await handle.evaluate((observer, token) => observer.dispose(token), owner.token) } finally { await handle.dispose() } }
                    // Start even after expiry; this can only retire the original handle, never inject into a new document.
                    const cleanup = dispose()
                    void cleanup.catch(() => undefined)
                    work.push(attempt(owner.label + ':observer-cleanup', () => cleanup, collectionStart + 1750))
                }
                if (owner.reader) {
                    const cleanup = owner.reader.dispose() // Node listeners are removed synchronously.
                    void cleanup.catch(() => undefined)
                    work.push(attempt(owner.label + ':kernel-detach', () => cleanup, collectionStart + 1750))
                }
                return work
            }))
            acceptingKernelCallbacks = false
            const screenshot: SelectionDiagnosticReport['screenshot'] = { path: null, missingReason: 'not-requested-on-success' }
            if (failed || options.screenshot === 'always') {
                if (originalDeadlineReached) screenshot.missingReason = 'original-test-deadline-reached'
                else if (page.isClosed() || page.url() !== fixture.root) screenshot.missingReason = 'original-root-unavailable'
                else {
                    const screenshotPath = testInfo.outputPath('blank-frame-selection-' + runId + '.png')
                    const captured = await attempt('screenshot', () => page.screenshot({ path: screenshotPath, fullPage: false, timeout: Math.max(1, Math.min(500, deadline - nodePerformance.now())) }), collectionStart + 1950)
                    if (captured.ok) { screenshot.path = screenshotPath; screenshot.missingReason = null }
                    else screenshot.missingReason = captured.reason
                }
            }
            const timeout = failed && originalError instanceof Error ? /(?:Timeout|Timed out|Test timeout of)\s+(\d+)\s*ms/i.exec(originalError.message) : null
            report = { diagnosticVersion: 1, runId, testId: testInfo.testId.slice(0, 200), title: testInfo.title.slice(0, 400), repeatEachIndex: testInfo.repeatEachIndex,
                origin: options.origin, git, browser, fixture, presentation: { ...options.presentation, viewport: page.viewportSize() }, startedAt, endedAt: new Date().toISOString(),
                collectionMs: nodePerformance.now() - collectionStart, outcome: { status: failed ? 'failed' : 'passed', errorName: failed ? errorName(originalError) : null, actionTimeoutMs: timeout?.[1] ? Number(timeout[1]) : null },
                stages, stageClock: { source: 'node-performance', timeOrigin: nodePerformance.timeOrigin },
                expectedSelection: { length: options.expectedText.length, sha256: createHash('sha256').update(options.expectedText).digest('hex') },
                documents: owners.map(owner => ({ label: owner.label, status: owner.status, missingReason: owner.missingReason, observation: owner.observation, kernel: owner.kernel })), screenshot, toolErrors }
            const reportPath = testInfo.outputPath('blank-frame-selection-' + runId + '.json')
            writeFileSync(reportPath, diagnosticJson(report))
            const attached = await attempt('attach', () => testInfo.attach('blank-frame-selection-' + runId, { path: reportPath, contentType: 'application/json' }))
            if (!attached.ok) writeFileSync(reportPath, diagnosticJson(report))
        } catch (error) {
            toolError('publish-bookkeeping', error)
            if (report) {
                try { writeFileSync(testInfo.outputPath('blank-frame-selection-' + runId + '.json'), diagnosticJson(report)) }
                catch { /* The original action still owns the test result; a missing report fails the separate artifact gate. */ }
            }
        } finally { marking = false; acceptingKernelCallbacks = false; page.off('framenavigated', navigated); page.off('framedetached', detached); page.off('close', closed) }
    }
    if (failed) throw originalError
    return result as T
}
