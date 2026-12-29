import { expect, type CDPSession, type Frame, type Page, type Worker } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { DiagnosticKernelReader, DiagnosticKernelState, SelectionDiagnosticMarker } from './frame-selection-diagnostics-types'
import type { PreparationMarker } from './native-preparation-diagnostics-types'

interface FrameTree { frame: { id: string; loaderId?: string; name?: string; url: string; urlFragment?: string }; childFrames?: FrameTree[] }
const treeFrames = (tree: FrameTree): FrameTree['frame'][] => [tree.frame, ...(tree.childFrames ?? []).flatMap(treeFrames)]

async function owningSession(page: Page, frame: Frame): Promise<CDPSession> {
    let owner: Frame | null = frame
    while (owner && owner !== page.mainFrame()) {
        try { return await page.context().newCDPSession(owner) }
        catch (error) {
            if (!(error instanceof Error) || !error.message.includes('does not have a separate CDP session')) throw error
        }
        owner = owner.parentFrame()
    }
    return page.context().newCDPSession(page)
}

async function exactKernelFrame(inspector: CDPSession, page: Page, frame: Frame): Promise<FrameTree['frame']> {
    const tree = await inspector.send('Page.getFrameTree')
    const candidates = treeFrames(tree.frameTree)
    const matches = frame === page.mainFrame() ? [tree.frameTree.frame] : candidates.filter(candidate => candidate.name === frame.name() && (candidate.url.split('#')[0] ?? candidate.url) + (candidate.urlFragment ?? '') === frame.url())
    const target = matches[0]
    if (matches.length !== 1 || !target) throw new Error('The exact frame target was not uniquely present in its CDP tree')
    return target
}

/** A session for the actual OOPIF (or its owning target), then an exact frame/world match. */
export async function withKernelWorld<T>(page: Page, frame: Frame, extensionId: string, run: (inspector: CDPSession, contextId: number) => Promise<T>): Promise<T> {
    const inspector = await owningSession(page, frame)
    const worlds = new Set<number>()
    let nativeFrameId = ''
    const created = (event: { context: { id: number; auxData?: unknown } }): void => {
        if ((event.context.auxData as { frameId?: string } | undefined)?.frameId === nativeFrameId) worlds.add(event.context.id)
    }
    try {
        const target = await exactKernelFrame(inspector, page, frame)
        nativeFrameId = target.id
        inspector.on('Runtime.executionContextCreated', created)
        await inspector.send('Runtime.enable')
        let contextId: number | undefined
        await expect.poll(async () => {
            for (const id of worlds) {
                try {
                    const result = await inspector.send('Runtime.evaluate', { contextId: id, expression: `typeof chrome !== 'undefined' && chrome.runtime?.id === ${JSON.stringify(extensionId)}`, returnByValue: true })
                    if (result.result.value === true) { contextId = id; return true }
                } catch { worlds.delete(id) }
            }
            return false
        }, { message: 'The exact document did not establish its extension isolated world' }).toBe(true)
        return await run(inspector, contextId!)
    } finally {
        inspector.off('Runtime.executionContextCreated', created)
        await inspector.detach()
    }
}

/** Diagnostic-only: adopt ONE already existing world, without polling or following a replacement context. */
export async function openFrameKernelReadOnly(page: Page, frame: Frame, extensionId: string, ownsDocument: () => boolean | Promise<boolean> = () => true,
    cleanupFailure: (stage: 'object-release' | 'detach', error: unknown) => void = () => undefined): Promise<DiagnosticKernelReader> {
    const inspector = await owningSession(page, frame), worlds = new Map<number, string | null>()
    const objectGroup = 'blank-selection-' + randomUUID()
    let nativeFrameId = '', contextId: number | undefined, retired = false, disposed = false
    const created = (event: { context: { id: number; uniqueId?: string; auxData?: unknown } }): void => {
        if ((event.context.auxData as { frameId?: string } | undefined)?.frameId === nativeFrameId) worlds.set(event.context.id, event.context.uniqueId ?? null)
    }
    const destroyed = (event: { executionContextId: number }): void => { worlds.delete(event.executionContextId); if (event.executionContextId === contextId) retired = true }
    const cleared = (): void => { retired = true; worlds.clear() }
    const removeListeners = (): void => {
        inspector.off('Runtime.executionContextCreated', created)
        inspector.off('Runtime.executionContextDestroyed', destroyed)
        inspector.off('Runtime.executionContextsCleared', cleared)
    }
    const current = async (): Promise<boolean> => {
        if (retired || disposed) return false
        const owns = await ownsDocument()
        return owns && !retired && !disposed
    }
    const requireOwner = async (): Promise<void> => { if (!await current()) throw new Error('Original diagnostic document retired during Kernel installation') }
    // A private remote closure, never a product global. Its document check and flag read are one browser operation.
    const probe = `typeof chrome!=="undefined"&&chrome.runtime?.id===${JSON.stringify(extensionId)}?(()=>{const ownerDocument=document,ownerRoot=document.documentElement;return function(){if(document!==ownerDocument||document.documentElement!==ownerRoot||!ownerRoot.isConnected)return{current:false,ready:null,enabled:null};return{current:true,ready:globalThis.__limidE2E_KernelReady===true,enabled:typeof globalThis.__limidE2E_KernelPolicy?.enabled==="boolean"?globalThis.__limidE2E_KernelPolicy.enabled:null}}})():null`
    const state = (value: unknown): DiagnosticKernelState => {
        if (value && typeof value === 'object' && 'current' in value && value.current === false) return { status: 'unavailable', ready: null, enabled: null, reason: 'original-kernel-document-retired' }
        if (!value || typeof value !== 'object' || !('current' in value) || value.current !== true || !('ready' in value) || typeof value.ready !== 'boolean' || !('enabled' in value) || value.enabled !== null && typeof value.enabled !== 'boolean') throw new Error('Unreadable Kernel flags')
        return { status: 'readable', ready: value.ready, enabled: value.enabled, reason: null }
    }
    const cleanup = async (): Promise<void> => {
        removeListeners()
        const errors: unknown[] = []
        try { await inspector.send('Runtime.releaseObjectGroup', { objectGroup }) }
        catch (error) { cleanupFailure('object-release', error); errors.push(error) }
        try { await inspector.detach() }
        catch (error) { cleanupFailure('detach', error); errors.push(error) }
        if (errors.length) throw new AggregateError(errors, 'Diagnostic Kernel cleanup failed')
    }
    try {
        await requireOwner()
        const target = await exactKernelFrame(inspector, page, frame)
        await requireOwner()
        nativeFrameId = target.id
        inspector.on('Runtime.executionContextCreated', created)
        inspector.on('Runtime.executionContextDestroyed', destroyed)
        inspector.on('Runtime.executionContextsCleared', cleared)
        await inspector.send('Runtime.enable')
        await requireOwner()
        const matches: { id: number; uniqueId: string; objectId: string }[] = []
        for (const [id, uniqueId] of worlds) {
            if (!uniqueId) continue // No numeric-ID fallback that could target a reused execution context.
            await requireOwner()
            let objectId: string | undefined
            try {
                const result = await inspector.send('Runtime.evaluate', { uniqueContextId: uniqueId, expression: probe, returnByValue: false, objectGroup })
                if (result.result.type === 'function') objectId = result.result.objectId
            }
            catch { continue } // An already destroyed non-matching world is not an original action failure.
            await requireOwner()
            if (objectId) matches.push({ id, uniqueId, objectId })
        }
        await requireOwner()
        const match = matches[0]
        if (matches.length !== 1 || !match || retired || !worlds.has(match.id)) throw new Error('The existing Kernel world was not uniquely readable')
        contextId = match.id
        inspector.off('Runtime.executionContextCreated', created)
        const readProbe = () => inspector.send('Runtime.callFunctionOn', { objectId: match.objectId, functionDeclaration: 'function(){return this()}', returnByValue: true })
        const first = await readProbe()
        await requireOwner()
        const initial = state(first.result.value)
        if (initial.status !== 'readable') throw new Error('Original diagnostic Kernel document was replaced during installation')
        return { metadata: { frameId: target.id, loaderId: target.loaderId ?? null, contextId: match.id, contextUniqueId: match.uniqueId }, initial,
            async read() {
                if (!await current()) return { status: 'unavailable', ready: null, enabled: null, reason: 'original-kernel-context-retired' }
                const result = await readProbe()
                if (!await current()) return { status: 'unavailable', ready: null, enabled: null, reason: 'original-kernel-context-retired-during-read' }
                return state(result.result.value)
            }, async dispose() { if (disposed) return; disposed = true; retired = true; await cleanup() } }
    } catch (error) { await cleanup().catch(() => undefined); throw error }
}

/**
 * Ready for the document as it is now. `document.open` replaces the content of a blank frame and gives it the address of
 * the page, and it removes the listeners of the Kernel. An answer for the address or the root element before that says
 * nothing about the new content: the Kernel notices the change on its next check and starts again.
 */
export async function expectKernelReady(inspector: CDPSession, contextId: number): Promise<void> {
    await expect.poll(async () => {
        const result = await inspector.send('Runtime.evaluate', { contextId, expression: 'globalThis.__limidE2E_KernelReady === true && globalThis.__limidE2E_KernelPolicy?.path === location.pathname && globalThis.__limidE2E_KernelRoot === document.documentElement', returnByValue: true })
        return result.result.value === true
    }, { message: 'The exact frame Kernel did not start for its current content' }).toBe(true)
}

export async function waitForFrameKernelReady(page: Page, frame: Frame, extensionId: string): Promise<void> {
    await withKernelWorld(page, frame, extensionId, expectKernelReady)
}

/** Observe the controller's adopted verdict, rather than treating the Worker's answer as a completed broadcast. */
export async function waitForFramePolicy(page: Page, frame: Frame, extensionId: string, enabled: boolean): Promise<void> {
    await withKernelWorld(page, frame, extensionId, async (inspector, contextId) => {
        await expect.poll(async () => {
            const result = await inspector.send('Runtime.evaluate', { contextId, expression: 'globalThis.__limidE2E_KernelPolicy?.enabled === ' + String(enabled), returnByValue: true })
            return result.result.value === true
        }).toBe(true)
    })
}

export interface FramePolicyApplication { enabled: boolean; serial: number }

/** Bind afresh after navigation; a matching boolean in an old or ambiguous world is insufficient. */
export async function waitForFramePolicyApplication(page: Page, frame: Frame, extensionId: string,
    { afterSerial = 0, enabled }: { afterSerial?: number; enabled?: boolean } = {}): Promise<FramePolicyApplication> {
    if (!Number.isSafeInteger(afterSerial) || afterSerial < 0) throw new Error('Invalid policy application baseline')
    const mainFrame = page.mainFrame(), expectedUrl = frame.url()
    const hostCurrent = (): boolean => !page.isClosed() && !frame.isDetached() && frame.page() === page && page.mainFrame() === mainFrame && frame.url() === expectedUrl
    if (!hostCurrent()) throw new Error('Policy application Page or Frame is unavailable')
    const inspector = await owningSession(page, frame), worlds = new Map<number, string>()
    let target: FrameTree['frame'] | undefined, binding: { id: number; uniqueId: string } | undefined, retired = false
    let adopted: FramePolicyApplication | undefined
    const created = (event: { context: { id: number; uniqueId?: string; auxData?: unknown } }): void => {
        if ((event.context.auxData as { frameId?: string } | undefined)?.frameId !== target?.id || !event.context.uniqueId) return
        if (binding?.id === event.context.id && binding.uniqueId !== event.context.uniqueId) retired = true
        worlds.set(event.context.id, event.context.uniqueId)
    }
    const destroyed = (event: { executionContextId: number }): void => { worlds.delete(event.executionContextId); if (binding?.id === event.executionContextId) retired = true }
    const cleared = (): void => { worlds.clear(); if (binding) retired = true }
    const requireCurrent = async (): Promise<void> => {
        if (!hostCurrent() || retired || binding && worlds.get(binding.id) !== binding.uniqueId) throw new Error('Original policy application document or world retired')
        const now = await exactKernelFrame(inspector, page, frame)
        if (!hostCurrent() || retired || now.id !== target?.id || now.loaderId !== target.loaderId || now.url !== target.url) throw new Error('Policy application crossed a document replacement')
    }
    const expression = `typeof chrome !== 'undefined' && chrome.runtime?.id === ${JSON.stringify(extensionId)} ? {policy: globalThis.__limidE2E_KernelPolicy ?? null} : null`
    try {
        target = await exactKernelFrame(inspector, page, frame)
        if (!target.loaderId) throw new Error('Policy application document has no unique loader identity')
        inspector.on('Runtime.executionContextCreated', created)
        inspector.on('Runtime.executionContextDestroyed', destroyed)
        inspector.on('Runtime.executionContextsCleared', cleared)
        await inspector.send('Runtime.enable')
        await expect.poll(async () => {
            await requireCurrent()
            let value: unknown
            if (!binding) {
                const matches: { id: number; uniqueId: string; value: unknown }[] = []
                for (const [id, uniqueId] of worlds) {
                    let result
                    try { result = await inspector.send('Runtime.evaluate', { uniqueContextId: uniqueId, expression, returnByValue: true }) }
                    catch { worlds.delete(id); continue }
                    await requireCurrent()
                    if (result.result.value !== null && result.result.value !== undefined) {
                        if (worlds.get(id) !== uniqueId) throw new Error('Original policy application world retired during binding')
                        matches.push({ id, uniqueId, value: result.result.value })
                    }
                }
                if (matches.length > 1) throw new Error('Policy application Kernel world is ambiguous')
                const match = matches[0]
                if (!match) return false
                binding = { id: match.id, uniqueId: match.uniqueId }; value = match.value
            } else {
                if (worlds.get(binding.id) !== binding.uniqueId) throw new Error('Original policy application world retired')
                const result = await inspector.send('Runtime.evaluate', { uniqueContextId: binding.uniqueId, expression, returnByValue: true })
                value = result.result.value
            }
            await requireCurrent()
            if (!value || typeof value !== 'object' || !('policy' in value) || !value.policy || typeof value.policy !== 'object') return false
            const policy = value.policy
            if (!('enabled' in policy) || typeof policy.enabled !== 'boolean' || !('serial' in policy) || typeof policy.serial !== 'number'
                || !Number.isSafeInteger(policy.serial) || policy.serial <= afterSerial || enabled !== undefined && policy.enabled !== enabled) return false
            adopted = { enabled: policy.enabled, serial: policy.serial }
            return true
        }, { message: 'The current unique Kernel world did not adopt a newer matching policy' }).toBe(true)
        await requireCurrent()
        if (!adopted) throw new Error('Missing current policy application')
        return adopted
    } finally {
        inspector.off('Runtime.executionContextCreated', created)
        inspector.off('Runtime.executionContextDestroyed', destroyed)
        inspector.off('Runtime.executionContextsCleared', cleared)
        await inspector.detach()
    }
}

/** Controlled protocol requests use the real native sender in this exact isolated world, without API replacement. */
export async function sendFrameRequest(page: Page, frame: Frame, extensionId: string, message: unknown): Promise<unknown> {
    return withKernelWorld(page, frame, extensionId, async (inspector, contextId) => {
        const result = await inspector.send('Runtime.evaluate', { contextId, expression: `chrome.runtime.sendMessage(${JSON.stringify(message)})`, awaitPromise: true, returnByValue: true })
        const value: unknown = result.result.value
        return value
    })
}

export async function nativeFrameTarget(worker: Worker, page: Page, frame: Frame): Promise<{ tabId: number; frameId: number; documentId: string; windowId: number }> {
    const mainFrame = page.mainFrame(), pageUrl = page.url(), frameUrl = frame.url(), isMain = frame === mainFrame
    const currentHost = () => !page.isClosed() && !frame.isDetached() && frame.page() === page && page.mainFrame() === mainFrame
        && page.url() === pageUrl && frame.url() === frameUrl && (frame === page.mainFrame()) === isMain
    if (!currentHost()) throw new Error('The Page or Frame is closed, detached or does not belong to this lookup')
    const target = await worker.evaluate(async ({ pageUrl, frameUrl, isMain }) => {
        let tabs: chrome.tabs.Tab[]
        try { tabs = await chrome.tabs.query({}) }
        catch { throw new Error('Native tab metadata read failed') }
        const roots: { tabId: number; windowId: number; root: chrome.webNavigation.GetAllFrameResultDetails; rows: chrome.webNavigation.GetAllFrameResultDetails[] }[] = []
        for (const tab of tabs) {
            if (tab.id === undefined) continue
            if (!Number.isInteger(tab.id) || tab.id < 0 || !Number.isInteger(tab.windowId) || tab.windowId < 0) throw new Error('Native tab identity is incomplete')
            let rows: chrome.webNavigation.GetAllFrameResultDetails[] | null
            try { rows = await chrome.webNavigation.getAllFrames({ tabId: tab.id }) }
            catch { throw new Error('Native frame metadata read failed') }
            for (const row of rows ?? []) {
                if (!Number.isInteger(row.frameId) || row.frameId < 0 || typeof row.url !== 'string' || typeof row.documentLifecycle !== 'string') throw new Error('Native frame identity is incomplete')
                if (row.frameId !== 0 || row.url !== pageUrl || row.documentLifecycle !== 'active') continue
                if (typeof row.documentId !== 'string' || !row.documentId) throw new Error('Native root document identity is incomplete')
                roots.push({ tabId: tab.id, windowId: tab.windowId, root: row, rows: rows! })
            }
        }
        const owner = roots[0]
        if (roots.length !== 1 || !owner) throw new Error('Expected exactly one active native root document')
        const matches = isMain ? [owner.root] : owner.rows.filter(row => row.frameId !== 0 && row.url === frameUrl && row.documentLifecycle === 'active')
        const document = matches[0]
        if (matches.length !== 1 || !document) throw new Error('Expected exactly one active native target document')
        if (typeof document.documentId !== 'string' || !document.documentId) throw new Error('Native target document identity is incomplete')
        const checkDocument = async (row: chrome.webNavigation.GetAllFrameResultDetails, label: string): Promise<void> => {
            let current: chrome.webNavigation.GetFrameResultDetails | null
            try { current = await chrome.webNavigation.getFrame({ tabId: owner.tabId, frameId: row.frameId, documentId: row.documentId }) }
            catch { throw new Error('Current native document read failed') }
            if (current?.documentId !== row.documentId || current.url !== row.url || current.documentLifecycle !== 'active'
                || ('frameId' in current && current.frameId !== row.frameId)) throw new Error('The native ' + label + ' document changed')
        }
        await checkDocument(owner.root, 'root')
        if (document !== owner.root) await checkDocument(document, 'target')
        return { tabId: owner.tabId, frameId: document.frameId, documentId: document.documentId, windowId: owner.windowId }
    }, { pageUrl, frameUrl, isMain })
    if (!currentHost()) throw new Error('The Page or Frame changed during native document lookup')
    return target
}

/** Read-only geometry followed by real pointer selection; no Selection API write. */
export async function selectFrameText(page: Page, frame: Frame, selector = '#text', marker?: SelectionDiagnosticMarker): Promise<string> {
    await page.bringToFront()
    marker?.mark('scroll-start')
    const target = frame.locator(selector)
    const owners: Awaited<ReturnType<Frame['frameElement']>>[] = []
    for (let current = frame; ;) {
        const parent = current.parentFrame()
        if (!parent) break
        owners.unshift(await current.frameElement())
        current = parent
    }
    const painted = () => page.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) })
    }))
    try {
        // A late locator.click scroll can retire the offered selection before its pointer reaches the trigger.
        // Position ancestor frames before selecting, and let the main compositor adopt each scroll.
        for (const owner of owners) { await owner.scrollIntoViewIfNeeded(); await painted() }
        await target.scrollIntoViewIfNeeded()
        await painted()
    } finally {
        for (const owner of owners) await owner.dispose()
    }
    marker?.mark('scroll-complete')
    const points = async () => {
        const box = await target.boundingBox()
        if (!box) throw new Error('No text geometry')
        const geometry = await target.evaluate(element => {
            const node = element.firstChild
            if (node?.nodeType !== Node.TEXT_NODE || !node.textContent) throw new Error('Expected one text node')
            const first = document.createRange(), last = document.createRange()
            first.setStart(node, 0); first.setEnd(node, 1)
            last.setStart(node, node.textContent.length - 1); last.setEnd(node, node.textContent.length)
            const a = first.getBoundingClientRect(), b = last.getBoundingClientRect(), bounds = element.getBoundingClientRect()
            return { text: node.textContent, first: { x: a.left + .5, y: a.top + a.height / 2 }, last: { x: b.right + 4, y: b.top + b.height / 2 }, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } }
        })
        const scale = { x: box.width / geometry.bounds.width, y: box.height / geometry.bounds.height }
        const point = (local: { x: number; y: number }) => ({ x: box.x + (local.x - geometry.bounds.x) * scale.x, y: box.y + (local.y - geometry.bounds.y) * scale.y })
        return { first: point(geometry.first), last: point(geometry.last), text: geometry.text }
    }
    const initial = await points()
    marker?.mark('pointer-start')
    await page.mouse.click(initial.first.x, initial.first.y)
    await expect.poll(() => frame.evaluate(() => document.hasFocus() && document.visibilityState === 'visible' && !(document.activeElement instanceof HTMLIFrameElement))).toBe(true)
    await painted()
    await frame.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) }) }))
    const { first, last, text } = await points()
    await page.mouse.move(first.x, first.y)
    await page.mouse.down()
    await page.mouse.move(last.x, last.y, { steps: 8 })
    await page.mouse.up()
    marker?.mark('pointer-complete')
    await expect.poll(() => frame.evaluate(() => document.getSelection()?.toString())).toBe(text)
    marker?.mark('selection-confirmed')
    return text
}

export async function selectFrameControl(page: Page, frame: Frame, selector = '#field', start = 7, length = 11, marker?: PreparationMarker): Promise<void> {
    marker?.mark('bring-to-front-start')
    await page.bringToFront()
    marker?.mark('bring-to-front-complete'); marker?.mark('control-click-start')
    await frame.locator(selector).click()
    marker?.mark('control-click-complete'); marker?.mark('focus-check-start')
    await expect(frame.locator(selector)).toBeFocused()
    await expect.poll(() => frame.evaluate(() => document.hasFocus() && document.visibilityState === 'visible')).toBe(true)
    await frame.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) }) }))
    marker?.mark('focus-check-complete'); marker?.mark('keyboard-selection-start')
    await page.keyboard.press('Control+Home')
    for (let i = 0; i < start; i++) await page.keyboard.press('ArrowRight')
    for (let i = 0; i < length; i++) await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(() => frame.locator(selector).evaluate((field: HTMLTextAreaElement | HTMLInputElement) => [field.selectionStart, field.selectionEnd])).toEqual([start, start + length])
    marker?.mark('keyboard-selection-complete')
}

export const frameTrigger = (frame: Frame) => frame.locator('limid-trigger .ai-trigger')
export const frameCard = (frame: Frame) => frame.locator('limid-quick-ui .ai-card')

export async function openFrameCard(frame: Frame, marker?: SelectionDiagnosticMarker): Promise<void> {
    await expect(frameTrigger(frame)).toBeVisible()
    marker?.mark('trigger-click-start')
    await frameTrigger(frame).click()
    await expect(frameCard(frame)).toBeVisible()
    marker?.mark('card-visible')
}
