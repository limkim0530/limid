import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { DEFAULT_SETTINGS } from '@limid/contracts'
import { AUTO_LOOKUP_DELAY } from '../../src/features/contextual-lookup/auto-lookup-controller'
import { AGREEMENT } from './consent'
import type { FixtureServer } from './fixture-server'
import { QUICK_CONTEXT_SOURCE } from './quick-contextual-page'

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
interface Result { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown; sessionId?: string }
interface NativeLookupState { visibility: string; term: string; waiting: string; enabled: boolean; value: string; focused: boolean; present: boolean; elapsed: number; deadlinePassed: boolean }
interface NativeVisibilityObservation extends NativeLookupState { trusted: boolean }
async function protocol(url: string) {
    const socket = new WebSocket(url), pending = new Map<number, { method: string; resolve(value: unknown): void; reject(reason: Error): void }>()
    const worlds = new Map<string, Set<number>>()
    const virtualTimeBudgets = new Map<string, number>()
    const diagnostics: { kind: string; id?: number | undefined; method?: string | undefined }[] = []
    let sequence = 0
    socket.addEventListener('message', event => {
        const message = JSON.parse(String(event.data)) as Result
        diagnostics.push({ kind: 'received', id: message.id, method: message.method })
        if (message.id === undefined) {
            if (message.method === 'Emulation.virtualTimeBudgetExpired' && message.sessionId) virtualTimeBudgets.set(message.sessionId, (virtualTimeBudgets.get(message.sessionId) ?? 0) + 1)
            if (message.method === 'Runtime.executionContextCreated' && message.sessionId) {
                const context = (message.params as { context: { id: number } }).context
                const current = worlds.get(message.sessionId) ?? new Set<number>()
                current.add(context.id); worlds.set(message.sessionId, current)
            }
            return
        }
        const operation = pending.get(message.id)
        pending.delete(message.id)
        if (message.error) operation?.reject(new Error(message.error.message)); else operation?.resolve(message.result)
    })
    socket.addEventListener('close', () => { for (const operation of pending.values()) operation.reject(new Error('Native Chrome closed during ' + operation.method)); pending.clear() })
    await new Promise<void>((resolve, reject) => { socket.addEventListener('open', () => resolve(), { once: true }); socket.addEventListener('error', () => reject(new Error('Native Chrome connection failed')), { once: true }) })
    const send = async <T,>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> => {
        const id = ++sequence
        diagnostics.push({ kind: 'sent', id, method })
        const result = new Promise<unknown>((resolve, reject) => { pending.set(id, { method, resolve, reject }); socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })) })
        let timer: ReturnType<typeof setTimeout> | undefined
        try { return await Promise.race([result, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { pending.delete(id); reject(new Error('Native CDP deadline: ' + method)) }, 10_000) })]) as T }
        finally { clearTimeout(timer) }
    }
    const evaluate = async <T,>(session: string, expression: string): Promise<T> => {
        const response = await send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text)
        return response.result.value
    }
    const advanceTime = async (session: string, ms: number): Promise<void> => {
        const completed = virtualTimeBudgets.get(session) ?? 0
        await send('Emulation.setVirtualTimePolicy', { policy: 'advance', budget: ms }, session)
        await until(async () => (virtualTimeBudgets.get(session) ?? 0) > completed, `virtual time budget ${ms} ms`)
    }
    return { send, evaluate, advanceTime, worlds, diagnostics, close: () => socket.close() }
}
async function until(check: () => Promise<boolean>, label: string, describe?: () => string): Promise<void> {
    const deadline = Date.now() + 15_000
    while (!await check()) { if (Date.now() > deadline) throw new Error('Native UI deadline: ' + label + (describe ? ': ' + describe() : '')); await delay(25) }
}

/** Feature-local native visibility proof with a CDP clock and no Playwright page attachment. */
export async function nativeContextualVisibility(surface: 'panel' | 'quick', server: FixtureServer, beforeHideDelayMs = 0) {
    const profile = mkdtempSync(join(tmpdir(), 'limid-native-contextual-')), target = resolve(profile)
    const checkPath = (): void => { if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('limid-native-contextual-')) throw new Error('Unexpected native Profile') }
    checkPath()
    const extension = resolve(import.meta.dirname, '../../.output/chrome-mv3-e2e')
    const child = spawn(chromium.executablePath(), ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-extensions-except=' + extension,
        '--load-extension=' + extension, '--enable-unsafe-extension-debugging', '--disable-component-extensions-with-background-pages', '--disable-backgrounding-occluded-windows', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--window-position=-32000,-32000', '--window-size=1000,1000'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4096) })
    let browser: Awaited<ReturnType<typeof protocol>> | undefined
    try {
        const active = join(profile, 'DevToolsActivePort')
        await until(async () => {
            if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Native Chrome exited (${child.exitCode}, ${child.signalCode}) before ${active}: ${stderr}`)
            return existsSync(active)
        }, 'DevTools endpoint', () => `pid=${child.pid}, exit=${child.exitCode}, signal=${child.signalCode}, stderr=${stderr}`)
        await until(async () => {
            let endpoint: string
            try { endpoint = readFileSync(active, 'utf8') } catch (error) {
                if (error && typeof error === 'object' && 'code' in error && (error.code === 'EBUSY' || error.code === 'ENOENT')) return false
                throw error
            }
            const [port, path] = endpoint.trim().split(/\r?\n/)
            if (!port || !path) return false
            try { browser = await protocol(`ws://127.0.0.1:${port}${path}`); return true } catch { return false }
        }, 'listening DevTools endpoint', () => `pid=${child.pid}, exit=${child.exitCode}, signal=${child.signalCode}, stderr=${stderr}`)
        if (!browser) throw new Error('Native browser unavailable')
        const client = browser
        const version = await client.send<Record<string, unknown>>('Browser.getVersion')
        let extensionId = ''
        await until(async () => {
            const targets = await client.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>('Target.getTargets')
            const options = targets.targetInfos.filter(target => target.type === 'page' && target.url.startsWith('chrome-extension://') && target.url.endsWith('/options.html'))
            if (!options.length) return false
            if (options.length !== 1) throw new Error('Native installed extension options are ambiguous')
            extensionId = options[0]!.url.split('/')[2] ?? ''
            return !!extensionId
        }, 'this installed extension')
        const page = async (url: string) => {
            const { targetId } = await client.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
            const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
            await client.send('Runtime.enable', {}, sessionId); await client.send('Page.enable', {}, sessionId)
            const navigation = await client.send<{ errorText?: string }>('Page.navigate', { url }, sessionId)
            if (navigation.errorText) throw new Error('Native navigation: ' + navigation.errorText + ' ' + url)
            await client.send('Page.bringToFront', {}, sessionId)
            await until(() => client.evaluate<boolean>(sessionId, 'location.href.split(/[?#]/)[0] === ' + JSON.stringify(url) + ' && document.readyState === "complete"'), 'page ready')
            return { targetId, sessionId }
        }
        const options = await page(`chrome-extension://${extensionId}/options.html`)
        const installedManifest = await client.evaluate<{ web_accessible_resources?: { resources: string[] }[] }>(options.sessionId, 'chrome.runtime.getManifest()')
        if (!installedManifest.web_accessible_resources?.some(row => row.resources.includes('contextual-lookup-ui.js'))) throw new Error('Native options do not belong to this installed extension')
        const settings = { ...structuredClone(DEFAULT_SETTINGS), defaultProviderId: 'native', providers: [{ id: 'native', name: 'Native contextual fixture', protocol: 'openai-chat', dialect: 'custom',
            baseUrl: server.baseUrl + '/v1', apiKey: 'sk-ok', defaultModelId: 'gpt-4o-mini', models: [{ id: 'gpt-4o-mini', generationPreferences: { reasoning: { mode: 'provider-default' } } }] }],
            rendering: { markdown: false, wordHover: false, lookupAutomatically: true, readLookupAloud: false }, vocabulary: { dictionaryMode: false, autoCollect: false, highlight: false }, appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }
        await client.evaluate(options.sessionId, 'chrome.storage.local.set(' + JSON.stringify({ settings, ...AGREEMENT }) + ')')
        const uiUrl = (surface === 'panel' ? `chrome-extension://${extensionId}/sidepanel.html` : server.pageUrl('quick-contextual')) + '?native-visibility=' + crypto.randomUUID()
        const tab = await client.evaluate<{ id: number; windowId: number }>(options.sessionId, 'chrome.tabs.create(' + JSON.stringify({ url: uiUrl, active: true }) + ')')
        let uiTarget = ''
        await until(async () => {
            const targets = await client.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>('Target.getTargets')
            const matches = targets.targetInfos.filter(target => target.type === 'page' && target.url === uiUrl)
            if (matches.length > 1) throw new Error('Native source target is ambiguous')
            uiTarget = matches[0]?.targetId ?? ''
            return !!uiTarget
        }, 'the unique native source tab')
        const ui = { targetId: uiTarget, ...await client.send<{ sessionId: string }>('Target.attachToTarget', { targetId: uiTarget, flatten: true }) }
        await client.send('Runtime.enable', {}, ui.sessionId); await client.send('Page.enable', {}, ui.sessionId)
        await client.send('Emulation.setFocusEmulationEnabled', { enabled: false }, ui.sessionId)
        await client.send('Page.bringToFront', {}, ui.sessionId)
        await until(() => client.evaluate<boolean>(ui.sessionId, 'document.readyState === "complete"'), 'native source ready')
        await client.send('Target.activateTarget', { targetId: ui.targetId })
        const root = surface === 'panel' ? 'document' : 'document.querySelector("limid-quick-ui")?.shadowRoot'
        const field = surface === 'panel' ? 'document.querySelector("#workbench-input")' : root + '?.querySelector(".ai-card__lookup textarea")'
        const status = root + '?.querySelector(' + JSON.stringify(surface === 'panel' ? '.lookup-automatic [role=status]' : '.ai-card__lookup-automatic [role=status]') + ')'
        const click = async (expression: string, count = 1): Promise<void> => {
            await until(() => client.evaluate<boolean>(ui.sessionId, 'Boolean(' + expression + ')'), 'click target')
            const point = await client.evaluate<{ x: number; y: number }>(ui.sessionId, `(async () => { const element = ${expression}; element.scrollIntoView({block:'center'}); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); const box = element.getBoundingClientRect(); return {x:box.x+box.width/2,y:box.y+box.height/2} })()`)
            await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: count }, ui.sessionId)
            await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: count }, ui.sessionId)
        }
        if (surface === 'panel') {
            await until(() => client.evaluate<boolean>(ui.sessionId, 'Boolean(document.querySelector("#workbench-input"))'), 'ready source input')
            await click(field); await client.evaluate(ui.sessionId, field + '.focus()'); await client.send('Input.insertText', { text: QUICK_CONTEXT_SOURCE }, ui.sessionId)
        } else {
            await until(async () => {
                for (const contextId of client.worlds.get(ui.sessionId) ?? []) {
                    try {
                        const result = await client.send<{ result: { value?: boolean } }>('Runtime.evaluate', { contextId, expression: 'globalThis.__limidE2E_KernelReady === true', returnByValue: true }, ui.sessionId)
                        if (result.result.value === true) return true
                    } catch { client.worlds.get(ui.sessionId)?.delete(contextId) }
                }
                return false
            }, 'actual first Kernel policy')
            await click('document.querySelector("#source")', 3)
            await click('document.querySelector("limid-trigger")?.shadowRoot?.querySelector(".ai-trigger")')
            await until(() => client.evaluate<boolean>(ui.sessionId, root + '?.querySelector(".ai-card")?.getAttribute("data-status") === "completed"'), 'ordinary parent')
            await until(() => client.evaluate<boolean>(ui.sessionId, 'Boolean(' + field + ')'), 'original lookup input mounted')
        }
        const sourceWindow = await client.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId: ui.targetId })
        const other = await client.evaluate<{ id: number; windowId: number }>(options.sessionId, `chrome.tabs.create({windowId:${tab.windowId},url:"about:blank",active:false})`)
        if (tab.windowId !== other.windowId) throw new Error('Native visibility tabs must share a browser window')
        const enabled = await client.evaluate<boolean>(options.sessionId, 'chrome.storage.local.get("settings").then(value => value.settings.rendering.lookupAutomatically)')
        await client.evaluate(ui.sessionId, field + '.focus()')
        const word = await client.evaluate<{ x: number; y: number }>(ui.sessionId,
            `(async () => { const field = ${field}; field.scrollIntoView({block:'center'}); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); const box = field.getBoundingClientRect(), style = getComputedStyle(field), canvas = document.createElement('canvas'), measure = canvas.getContext('2d'); measure.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily; return {x:box.x+parseFloat(style.borderLeftWidth)+parseFloat(style.paddingLeft)+measure.measureText('The ').width+measure.measureText('bank').width/2,y:box.y+parseFloat(style.borderTopWidth)+parseFloat(style.paddingTop)+parseFloat(style.lineHeight)/2} })()`)
        const readState = 'globalThis.__nativeContextualRead()'
        // Native tab/window commands must not race the 500 ms timer on a slow host.
        // Virtual time stays paused when the source debugger detaches. Date.now() rounds each reading on its own, so an exact
        // 499 ms advance sometimes reads as 498; the difference of two precise readings does not.
        await client.send('Emulation.setVirtualTimePolicy', { policy: 'pause' }, ui.sessionId)
        await client.evaluate(ui.sessionId, `(() => {
            const field = ${field}, status = ${status}, observations = [], started = performance.now();
            let deadlinePassed = false;
            setTimeout(() => { deadlinePassed = true }, ${AUTO_LOOKUP_DELAY});
            const read = () => ({ visibility:document.visibilityState, term:field.value.slice(field.selectionStart,field.selectionEnd), waiting:status.textContent ?? '',
                enabled:${enabled}, value:field.value, focused:field.getRootNode().activeElement === field, present:field.isConnected, elapsed:Math.round(performance.now()-started), deadlinePassed });
            globalThis.__nativeContextualRead = read; globalThis.__nativeContextualVisibility = observations;
            document.addEventListener('visibilitychange', event => observations.push({...read(), trusted:event.isTrusted}));
        })()`)
        const count = server.requests.length
        await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...word, button: 'left', buttons: 1, clickCount: 2 }, ui.sessionId)
        await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...word, button: 'left', buttons: 0, clickCount: 2 }, ui.sessionId)
        const state = () => client.evaluate<NativeLookupState>(ui.sessionId, readState)
        await client.advanceTime(ui.sessionId, AUTO_LOOKUP_DELAY - 1)
        const before = await state()
        if (before.visibility !== 'visible' || before.term.trim() !== 'bank' || !before.waiting || !before.enabled || !before.focused || !before.present) throw new Error('Native selection did not arm a visible local intent: ' + JSON.stringify(before))
        if (before.elapsed !== AUTO_LOOKUP_DELAY - 1 || before.deadlinePassed || server.requests.length !== count) throw new Error('Native intent did not remain pending before its deadline: ' + JSON.stringify(before))
        if (beforeHideDelayMs > 0) await delay(beforeHideDelayMs)
        // An attached debugger can keep a background page visible. Observe the native event while detached.
        await client.send('Target.detachFromTarget', { sessionId: ui.sessionId })
        await client.evaluate(options.sessionId, `chrome.tabs.update(${other.id},{active:true})`)
        const inactive = await client.evaluate<boolean>(options.sessionId, `chrome.tabs.get(${tab.id}).then(tab => !tab.active)`)
        if (!inactive) throw new Error('Native source tab did not become inactive')
        await client.evaluate(options.sessionId, `chrome.windows.update(${tab.windowId},{state:"minimized"})`)
        const minimized = await client.evaluate<boolean>(options.sessionId, `chrome.windows.get(${tab.windowId}).then(window => window.state === "minimized")`)
        if (!minimized) throw new Error('Native source window did not minimize')
        await delay(650)
        if (server.requests.length !== count) throw new Error('Hidden source submitted a request')
        const restoredWindow = await client.evaluate<{ state: string }>(options.sessionId, `chrome.windows.update(${tab.windowId},{state:"normal",focused:true})`)
        if (restoredWindow.state !== 'normal') throw new Error('Native source window did not restore')
        await client.evaluate(options.sessionId, `chrome.tabs.update(${tab.id},{active:true})`)
        await client.evaluate(options.sessionId, `chrome.tabs.remove(${other.id})`)
        await delay(50)
        const attached = await client.send<{ sessionId: string }>('Target.attachToTarget', { targetId: ui.targetId, flatten: true })
        ui.sessionId = attached.sessionId
        await client.send('Runtime.enable', {}, ui.sessionId)
        await client.send('Emulation.setFocusEmulationEnabled', { enabled: false }, ui.sessionId)
        await until(async () => (await state()).visibility === 'visible', 'native restored document')
        const observations = await client.evaluate<NativeVisibilityObservation[]>(ui.sessionId, 'globalThis.__nativeContextualVisibility')
        const hidden = observations.find(value => value.visibility === 'hidden')
        if (!hidden?.trusted || !observations.some(value => value.visibility === 'visible' && value.trusted)) throw new Error('Detached native tab did not report hidden and restored visibility: ' + JSON.stringify(observations))
        const restored = await state()
        if (hidden.waiting || hidden.term || restored.waiting || restored.term) throw new Error('Native visibility did not cancel its pending selection: ' + JSON.stringify({ hidden, restored }))
        if (hidden.elapsed !== before.elapsed || restored.elapsed !== before.elapsed || restored.deadlinePassed) throw new Error('Native clock advanced while detached: ' + JSON.stringify({ before, hidden, restored }))
        await client.advanceTime(ui.sessionId, 1)
        const atDeadline = await state()
        if (!atDeadline.deadlinePassed || atDeadline.elapsed !== AUTO_LOOKUP_DELAY) throw new Error('Restored native clock did not reach the lookup deadline: ' + JSON.stringify(atDeadline))
        await client.advanceTime(ui.sessionId, 150)
        const afterDeadline = await state()
        if (server.requests.length !== count || afterDeadline.waiting || afterDeadline.term) throw new Error('Restored source replayed its intent: ' + JSON.stringify(afterDeadline))
        return { surface, recordedAt: new Date().toISOString(), browser: version, profile, extensionId, nativeWindowId: sourceWindow.windowId,
            sourceTargetId: ui.targetId, sourceTabId: tab.id, otherTabId: other.id, tabWindowId: tab.windowId, sourceInactive: inactive,
            before, hidden, restored, atDeadline, afterDeadline, observations, beforeHideDelayMs, sourceDetachedDuringHidden: true, focusEmulationCleared: true, nativeWindowMinimized: minimized,
            baselineRequests: count, finalRequests: server.requests.length,
            control: 'Direct native CDP and this extension manifest. Virtual time paused at 499 ms across source debugger detach, native hide and restore, then advanced through the 500 ms deadline with a real timer control. Debug focus emulation explicitly cleared; own native source window minimized and restored while source debugger is detached. Read-only trusted native visibility events; no Document/Permission/Speech override, synthetic visibility event or production seam.' }
    } catch (reason) {
        console.error(JSON.stringify({ surface, nativeProtocol: browser?.diagnostics.slice(-24), childPid: child.pid, childExit: child.exitCode, childSignal: child.signalCode, stderr, reason: String(reason) }))
        throw reason
    } finally {
        if (browser) { try { await browser.send('Browser.close') } catch { /* Chrome may close before acknowledging. */ } browser.close() }
        if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(2000)])
        if (child.exitCode === null) child.kill()
        checkPath(); rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
}
