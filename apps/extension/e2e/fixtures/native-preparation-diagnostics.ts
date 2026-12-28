import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { clearTimeout, setTimeout } from 'node:timers'
import type { Frame, JSHandle, Page, TestInfo } from '@playwright/test'
import { installPreparationObserver } from './native-preparation-diagnostics-observer'
import { inspectPreparationWindow } from './native-quick-window'
import { preparationPhases } from './native-preparation-diagnostics-types'
import type { PreparationCase, PreparationDocument, PreparationIdentity, PreparationMarker, PreparationObserver, PreparationReport, PreparationRequests, PreparationStatus, PreparationTimeline } from './native-preparation-diagnostics-types'

interface PreparationOptions {
    enabled?: boolean; page: Page; target?: Frame; selector: '#field' | '#text-input' | '#ta'; testInfo: TestInfo
    case: PreparationCase; origin: 'natural' | 'controlled'; nativePageActivity?: boolean; inspectRegisteredWindow?: boolean
    expectedText: string; start?: number; presentation: PreparationReport['presentation']['configured']
    requests: () => readonly { completed: boolean; aborted: boolean }[]
    identity?: (frame: Frame) => Promise<PreparationIdentity>
}
interface Owner {
    label: 'root' | 'target'; token: string; frame: Frame; status: PreparationStatus; reason: string | null; navigationObserved: boolean
    handle: JSHandle<PreparationObserver> | null; observation: PreparationDocument | null; nativeIdentity: PreparationReport['documents'][number]['nativeIdentity']
}
const nameOf = (error: unknown): string => error instanceof Error && /^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(error.name) ? error.name : error instanceof Error ? 'Error' : 'NonErrorThrown'
const updateRange = <T extends { seq: number }>(timeline: PreparationTimeline<T>): void => { timeline.firstSeq = timeline.events[0]?.seq ?? null; timeline.lastSeq = timeline.events.at(-1)?.seq ?? null }

/** Deterministic eviction counts every lost event, including report-wide byte trimming. */
export function preparationJson(report: PreparationReport): string {
    const timelines = [report.stages, ...report.documents.flatMap(owner => owner.observation ? [owner.observation.timeline] : [])]
    report.truncated ||= timelines.some(timeline => timeline.dropped > 0) || report.toolErrorsDropped > 0 || report.requests.initial.omitted > 0 || report.requests.final.omitted > 0
    let json = JSON.stringify(report) + '\n'
    while (Buffer.byteLength(json) > 64 * 1024) {
        const largest = timelines.reduce<PreparationTimeline<{ seq: number }> | null>((previous, current) => current.events.length > (previous?.events.length ?? 0) ? current : previous, null)
        if (!largest?.events.length) throw new Error('Preparation metadata exceeded its fixed byte cap')
        largest.events.shift(); largest.dropped++; updateRange(largest); report.truncated = true
        json = JSON.stringify(report) + '\n'
    }
    return json
}

/** Opt in around the ORIGINAL callback; neither a tool error nor a late result owns its outcome. */
export async function withPreparationDiagnostics<T>(options: PreparationOptions, run: (marker?: PreparationMarker) => Promise<T>): Promise<T> {
    if (options.enabled !== true) return run()
    const { page, testInfo } = options, runId = randomUUID(), startedAt = new Date().toISOString()
    const stages: PreparationReport['stages'] = { events: [], dropped: 0, firstSeq: null, lastSeq: null }, toolErrors: PreparationReport['toolErrors'] = []
    let stageSeq = 0, marking = true, accepting = true, installing = true, toolErrorsDropped = 0
    const toolError = (stage: string, error: unknown, reason = 'operation-failed'): void => {
        if (!accepting) return
        if (toolErrors.length < 16) toolErrors.push({ stage: stage.slice(0, 200), name: nameOf(error), reason: reason.slice(0, 200) })
        else toolErrorsDropped++
    }
    const requests = (): PreparationRequests => {
        try {
            const records = options.requests(), total = records.length, offset = Math.max(0, total - 16)
            return { status: 'readable', reason: null, total, records: records.slice(offset).map((request, index) => ({ seq: offset + index + 1, completed: request.completed, aborted: request.aborted })), omitted: offset }
        } catch (error) { toolError('requests-read', error); return { status: 'unavailable', reason: 'requests-read-failed', total: null, records: [], omitted: 0 } }
    }
    const marker: PreparationMarker = { mark(phase) {
        if (!marking || !preparationPhases.includes(phase)) return
        stages.events.push({ seq: ++stageSeq, phase, now: performance.now(), requests: requests() })
        if (stages.events.length > 128) { stages.events.shift(); stages.dropped++ }
        updateRange(stages)
    } }
    type Attempt<V> = { ok: true; value: V } | { ok: false; reason: string }
    const attempt = async <V>(stage: string, operation: () => Promise<V>, deadline: number, late?: (value: V) => void): Promise<Attempt<V>> => {
        const remaining = deadline - performance.now()
        if (remaining <= 0) { toolError(stage, new Error(), 'collection-budget-expired'); return { ok: false, reason: 'collection-budget-expired' } }
        let timer: ReturnType<typeof setTimeout> | undefined, expired = false
        try {
            const work = Promise.resolve().then(operation).then(value => { if (expired) late?.(value); return { ok: true as const, value } }, (error: unknown) => ({ ok: false as const, error }))
            const timeout = new Promise<{ ok: false; reason: string }>(resolve => { timer = setTimeout(() => { expired = true; resolve({ ok: false, reason: 'collection-budget-expired' }) }, remaining) })
            const result = await Promise.race([work, timeout])
            if (!result.ok) { const reason = 'reason' in result ? result.reason : 'operation-failed'; toolError(stage, 'error' in result ? result.error : new Error(), reason); return { ok: false, reason } }
            return result
        } finally { if (timer) clearTimeout(timer) }
    }
    const root = page.mainFrame(), target = options.target ?? root
    const owners: Owner[] = ([['root', root], ...(target === root ? [] : [['target', target]])] as ['root' | 'target', Frame][]).map(([label, frame]) => ({ label, frame, token: runId + ':' + label,
        status: 'observing', reason: null, navigationObserved: false, handle: null, observation: null, nativeIdentity: { status: 'unavailable', source: 'not-requested', value: null, reason: 'no-native-identity-reader' } }))
    const retire = (owner: Owner, status: PreparationStatus, reason: string): void => { if (owner.status === 'observing' || owner.status === 'collected') { owner.status = status; owner.reason = reason } }
    const navigated = (frame: Frame): void => { for (const owner of owners) if (owner.frame === frame || frame === root) owner.navigationObserved = true }
    const detached = (frame: Frame): void => { for (const owner of owners) if (owner.frame === frame) retire(owner, 'detached', 'original-frame-detached') }
    const closed = (): void => { for (const owner of owners) retire(owner, 'closed', 'original-page-closed') }
    page.on('framenavigated', navigated); page.on('framedetached', detached); page.on('close', closed)
    const cleanup = async (handle: JSHandle<PreparationObserver>, token: string): Promise<void> => { try { await handle.evaluate((observer, token) => observer.dispose(token), token) } finally { await handle.dispose() } }
    const lateCleanup = (handle: JSHandle<PreparationObserver>, token: string): void => { void cleanup(handle, token).catch(() => undefined) }
    const git: PreparationReport['git'] = { value: null, source: 'git-rev-parse', reason: null }, browser: PreparationReport['browser'] = { value: null, source: 'playwright-browser', reason: null }
    try { git.value = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true, timeout: 1000 }).trim().slice(0, 80) }
    catch { git.reason = 'git-unavailable' }
    try { browser.value = page.context().browser()?.version()?.slice(0, 80) ?? null; if (!browser.value) browser.reason = 'browser-unavailable' }
    catch { browser.reason = 'browser-unavailable' }
    const nativeWindow: PreparationReport['nativeWindow'] = { status: 'unavailable', reason: options.nativePageActivity ? 'original-title-not-registered' : 'ordinary-context-has-no-native-owner', source: 'not-requested', initial: null, final: null }
    const readWindow = async (deadline: number): Promise<NonNullable<PreparationReport['nativeWindow']['initial']>> => {
        const original = owners[0]
        if (!original?.handle || !await original.handle.evaluate((observer, token) => observer.ownsDocument(token), original.token)) throw new Error('Original native window Document unavailable')
        const value = await inspectPreparationWindow(page.context(), page, Math.min(1000, deadline - performance.now()))
        if (!await original.handle.evaluate((observer, token) => observer.ownsDocument(token), original.token)) throw new Error('Original native window Document retired during Inspect')
        return value
    }
    const initialRequests = requests()
    let failed = false, originalError: unknown, result: T | undefined, ran = false
    let report: PreparationReport | undefined
    try {
        const installDeadline = performance.now() + 2000
        await Promise.all(owners.map(async owner => {
            const installed = await attempt(owner.label + ':install', () => owner.frame.evaluateHandle(installPreparationObserver,
                { token: owner.token, label: owner.label, selector: owner.frame === target ? options.selector : null }), installDeadline, handle => lateCleanup(handle, owner.token))
            if (!installed.ok) { retire(owner, 'unavailable', installed.reason); return }
            if (!installing || owner.status !== 'observing' || owner.navigationObserved) { retire(owner, 'replaced', 'navigation-during-original-owner-install'); lateCleanup(installed.value, owner.token); return }
            owner.handle = installed.value
            const initial = await attempt(owner.label + ':initial', () => owner.handle!.evaluate((observer, token) => ({ current: observer.ownsDocument(token), data: observer.initial }), owner.token), installDeadline)
            if (!initial.ok || !initial.value.current || initial.value.data.token !== owner.token || initial.value.data.label !== owner.label) {
                retire(owner, initial.ok && !initial.value.current ? 'replaced' : 'unavailable', initial.ok ? 'original-owner-not-current' : initial.reason); return
            }
            if (owner.status !== 'observing' || !installing || owner.navigationObserved) { retire(owner, 'replaced', 'navigation-during-original-owner-initial-read'); return }
            owner.observation = initial.value.data
            if (options.identity) {
                const identity = await attempt(owner.label + ':identity', () => options.identity!(owner.frame), installDeadline)
                const current = await attempt(owner.label + ':identity-owner', () => owner.handle!.evaluate((observer, token) => observer.ownsDocument(token), owner.token), installDeadline)
                if (identity.ok && current.ok && current.value && owner.status === 'observing' && installing) {
                    const value = identity.value
                    if ([value.frameId, value.tabId, value.windowId].every(Number.isSafeInteger) && /^[a-zA-Z0-9-]{1,200}$/.test(value.documentId)) owner.nativeIdentity = { status: 'readable', source: 'nativeFrameTarget-webNavigation', value: { frameId: value.frameId, tabId: value.tabId, windowId: value.windowId, documentId: value.documentId }, reason: null }
                    else { owner.nativeIdentity.reason = 'invalid-native-identity'; toolError(owner.label + ':identity', new Error(), 'invalid-native-identity') }
                } else {
                    owner.nativeIdentity.reason = current.ok && !current.value ? 'original-owner-retired-during-identity-read' : 'identity-unavailable'
                    if (current.ok && !current.value) retire(owner, 'replaced', owner.nativeIdentity.reason)
                }
            }
        }))
        if (options.nativePageActivity && options.inspectRegisteredWindow && process.platform === 'win32') {
            nativeWindow.source = 'registered-owner-Inspect'
            const inspected = await attempt('native-window-initial', () => readWindow(installDeadline), installDeadline)
            if (inspected.ok) { nativeWindow.initial = inspected.value; nativeWindow.reason = null }
            else nativeWindow.reason = inspected.reason
        } else if (options.nativePageActivity && options.inspectRegisteredWindow) nativeWindow.reason = 'unsupported-os'
        installing = false
        marker.mark('start'); ran = true
        try { result = await run(marker) } catch (error) { failed = true; originalError = error }
        marker.mark('end'); marking = false
    } catch (error) {
        toolError('install-bookkeeping', error); installing = false
        if (!ran) { marker.mark('start'); try { result = await run(marker) } catch (actionError) { failed = true; originalError = actionError } }
        marker.mark('end'); marking = false
    } finally {
        installing = false; marking = false
        const collectionStart = performance.now(), deadline = collectionStart + 2000, deadlineReached = testInfo.status === 'timedOut'
        try {
            await Promise.all(owners.map(async owner => {
                if (!owner.handle || owner.status !== 'observing' || deadlineReached) {
                    if (deadlineReached) retire(owner, 'unavailable', 'original-test-deadline-reached')
                    return
                }
                const read = await attempt(owner.label + ':collect', () => owner.handle!.evaluate((observer, token) => observer.finish(token), owner.token), collectionStart + 1200)
                if (read.ok && read.value.token === owner.token && read.value.label === owner.label && owner.status === 'observing') {
                    owner.observation = read.value; owner.status = read.value.status; owner.reason = read.value.reason
                } else if (owner.status === 'observing') retire(owner, owner.navigationObserved ? 'replaced' : 'unavailable', read.ok ? 'collected-owner-mismatch' : read.reason)
            }))
            if (nativeWindow.initial && !deadlineReached && owners.every(owner => owner.status === 'collected')) {
                const inspected = await attempt('native-window-final', () => readWindow(collectionStart + 1200), collectionStart + 1200)
                if (inspected.ok) { nativeWindow.final = inspected.value; nativeWindow.status = 'readable'; nativeWindow.reason = null }
                else nativeWindow.reason = inspected.reason
            } else if (nativeWindow.initial) nativeWindow.reason = 'original-owner-unavailable-at-collection'
            await Promise.all(owners.flatMap(owner => {
                if (!owner.handle) return []
                const work = cleanup(owner.handle, owner.token); void work.catch(() => undefined)
                return [attempt(owner.label + ':dispose', () => work, deadlineReached ? collectionStart : collectionStart + 1750)]
            }))
            const screenshot: PreparationReport['screenshot'] = { path: null, reason: 'not-requested-on-success' }
            if (failed) {
                if (deadlineReached) screenshot.reason = 'original-test-deadline-reached'
                else if (page.isClosed() || owners[0]?.status !== 'collected') screenshot.reason = 'original-root-unavailable'
                else {
                    const path = testInfo.outputPath('native-preparation-' + runId + '.png')
                    const captured = await attempt('screenshot', () => page.screenshot({ path, fullPage: false, timeout: Math.max(1, Math.min(500, deadline - performance.now())) }), Math.min(deadline - 50, performance.now() + 500))
                    if (captured.ok) { screenshot.path = path; screenshot.reason = null } else screenshot.reason = captured.reason
                }
            }
            const timeout = failed && originalError instanceof Error ? /(?:Timeout|Timed out|Test timeout of)\s+(\d+)\s*ms/i.exec(originalError.message)?.[1] : undefined
            const start = options.start ?? 7
            report = { diagnosticVersion: 1, runId, testId: testInfo.testId.slice(0, 200), title: testInfo.title.slice(0, 400), repeatEachIndex: testInfo.repeatEachIndex,
                case: options.case, origin: options.origin, git, browser,
                focusMode: options.nativePageActivity ? { kind: 'native-page-activity', emulated: false, source: 'connectOverCDP-noDefaults' } : { kind: 'playwright-context', emulated: true, source: 'launchPersistentContext' },
                presentation: { configured: options.presentation, viewport: page.viewportSize() }, expected: { start, end: start + options.expectedText.length, length: options.expectedText.length, sha256: createHash('sha256').update(options.expectedText).digest('hex') },
                startedAt, endedAt: new Date().toISOString(), collectionMs: performance.now() - collectionStart,
                collectionStatus: owners.every(owner => owner.status === 'collected' && owner.nativeIdentity.status === 'readable') && nativeWindow.status === 'readable' && toolErrors.length === 0 ? 'complete' : 'partial',
                stageClock: { source: 'node-performance', timeOrigin: performance.timeOrigin }, stages,
                documents: owners.map(owner => ({ label: owner.label, token: owner.token, status: owner.status, reason: owner.reason, observation: owner.observation, nativeIdentity: owner.nativeIdentity })),
                requests: { initial: initialRequests, final: requests() }, nativeWindow,
                outcome: { status: failed ? 'failed' : 'passed', errorName: failed ? nameOf(originalError) : null, actionTimeoutMs: timeout ? Number(timeout) : null, testDeadlineReached: deadlineReached },
                screenshot, toolErrors, toolErrorsDropped, truncated: false }
            const path = testInfo.outputPath('native-preparation-' + runId + '.json')
            writeFileSync(path, preparationJson(report)) // The durable original exists before Playwright copies its attachment.
            const attached = await attempt('attach', () => testInfo.attach('native-preparation-' + runId, { path, contentType: 'application/json' }), deadline)
            if (!attached.ok) { report.collectionStatus = 'partial'; report.toolErrorsDropped = toolErrorsDropped; writeFileSync(path, preparationJson(report)) }
        } catch (error) {
            toolError('publish-bookkeeping', error)
            if (report) { report.collectionStatus = 'partial'; report.toolErrorsDropped = toolErrorsDropped; try { writeFileSync(testInfo.outputPath('native-preparation-' + runId + '.json'), preparationJson(report)) } catch { /* The separate artifact assertion owns missing reports. */ } }
        } finally { accepting = false; marking = false; page.off('framenavigated', navigated); page.off('framedetached', detached); page.off('close', closed) }
    }
    if (failed) throw originalError
    return result as T
}

/** Fixed tests separately require a real report; a failed artifact cannot pass silently. */
export function readPreparationReport(info: TestInfo): PreparationReport {
    const attachment = info.attachments.filter(value => value.name.startsWith('native-preparation-') && value.contentType === 'application/json').at(-1)
    if (!attachment?.path) throw new Error('Missing preparation diagnostic attachment')
    return JSON.parse(readFileSync(attachment.path, 'utf8')) as PreparationReport
}
