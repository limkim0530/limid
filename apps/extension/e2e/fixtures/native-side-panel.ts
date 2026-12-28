import { expect, type BrowserContext, type CDPSession, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'

interface Reply { id?: number; result?: unknown; error?: { message: string } }
interface RuntimeReply { result: { value?: unknown }; exceptionDetails?: { text: string } }

/** Side panels are real browser targets, but Playwright deliberately omits them from context.pages(). */
export interface NativeSidePanel {
    targetId: string
    windowId: number
    evaluate<T>(expression: string): Promise<T>
    viewport(width: number, height: number): Promise<void>
    key(key: 'ArrowRight' | 'Enter' | 'Escape'): Promise<void>
    insertText(text: string, selector?: string): Promise<void>
    clickText(text: string, selector?: string): Promise<void>
    screenshot(path: string): Promise<void>
    detach(): Promise<void>
}

/** A nested CDP session attaches to the existing native target; it never opens a sidepanel.html tab. */
async function attachPanel(cdp: CDPSession, targetId: string): Promise<NativeSidePanel> {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false })
    let serial = 0
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
    const received = ({ sessionId: source, message }: { sessionId: string; message: string }): void => {
        if (source !== sessionId) return
        const reply = JSON.parse(message) as Reply
        if (reply.id === undefined) return
        const waiting = pending.get(reply.id)
        pending.delete(reply.id)
        if (reply.error) waiting?.reject(new Error(reply.error.message))
        else waiting?.resolve(reply.result)
    }
    cdp.on('Target.receivedMessageFromTarget', received)
    const request = <T>(method: string, params: object = {}): Promise<T> => {
        const id = ++serial
        return new Promise<T>((resolve, reject) => {
            pending.set(id, { resolve: value => resolve(value as T), reject })
            void cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch((error: unknown) => {
                pending.delete(id)
                reject(error instanceof Error ? error : new Error(String(error)))
            })
        })
    }
    const evaluate = async <T>(expression: string): Promise<T> => {
        const reply = await request<RuntimeReply>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text)
        return reply.result.value as T
    }
    const detach = async (): Promise<void> => {
        cdp.off('Target.receivedMessageFromTarget', received)
        for (const entry of pending.values()) entry.reject(new Error('Native panel session detached'))
        pending.clear()
        // A native close already destroys its target and session.
        await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined)
    }
    try {
        const windowId = await evaluate<number>('chrome.windows.getCurrent().then(window => window.id)')
        return {
            targetId, windowId, evaluate, detach,
            async viewport(width, height) {
                await request('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
            },
            async key(key) {
                for (const type of ['keyDown', 'keyUp']) await request('Input.dispatchKeyEvent', { type, key, code: key,
                    windowsVirtualKeyCode: { Enter: 13, Escape: 27, ArrowRight: 39 }[key], ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) })
            },
            async insertText(text, selector = '#workbench-input') {
                await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`)
                await request('Input.insertText', { text })
            },
            async clickText(text, selector = 'button') {
                const point = await evaluate<{ x: number; y: number }>(`(() => {
                    const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.textContent.trim() === ${JSON.stringify(text)} && !button.disabled && button.getBoundingClientRect().width > 0);
                    if (!button) throw new Error('Missing native panel button');
                    button.scrollIntoView({ block: 'center' });
                    const rect = button.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
                })()`)
                await request('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
                await request('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
                await request('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
            },
            async screenshot(path) {
                const { data } = await request<{ data: string }>('Page.captureScreenshot', { captureBeyondViewport: false })
                writeFileSync(path, Buffer.from(data, 'base64'))
            },
        }
    } catch (error) { await detach(); throw error }
}

export async function nativeSidePanel(context: BrowserContext, extensionId: string) {
    const browser = context.browser()
    if (!browser) throw new Error('Native side-panel tests require a browser CDP session')
    const cdp = await browser.newBrowserCDPSession()
    const control = context.pages().find(page => page.url() === `chrome-extension://${extensionId}/options.html`)
    if (!control) throw new Error('Expected the installed extension control page')
    const panels = new Set<NativeSidePanel>()
    return {
        version: () => cdp.send('Browser.getVersion'),
        contexts: () => control.evaluate(() => chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })),
        async restartWorker(): Promise<{ previousTarget: string; currentTarget: string }> {
            const observer = await context.newCDPSession(control)
            const versions = new Map<string, { versionId: string; scriptURL: string; runningStatus: string; targetId?: string }>()
            observer.on('ServiceWorker.workerVersionUpdated', ({ versions: updates }) => { for (const version of updates) versions.set(version.versionId, version) })
            try {
                await observer.send('ServiceWorker.enable')
                await expect.poll(() => [...versions.values()].some(version => version.scriptURL === `chrome-extension://${extensionId}/background.js` && version.runningStatus === 'running')).toBe(true)
                const version = [...versions.values()].find(version => version.scriptURL === `chrome-extension://${extensionId}/background.js` && version.runningStatus === 'running')!
                const previousTarget = version.targetId!
                await observer.send('ServiceWorker.stopWorker', { versionId: version.versionId })
                await expect.poll(async () => (await cdp.send('Target.getTargets')).targetInfos.some(target => target.targetId === previousTarget)).toBe(false)
                await control.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'settings.projection.get' }))
                let currentTarget = ''
                await expect.poll(async () => {
                    currentTarget = (await cdp.send('Target.getTargets')).targetInfos.find(target => target.type === 'service_worker' && target.url === `chrome-extension://${extensionId}/background.js`)?.targetId ?? ''
                    return !!currentTarget
                }).toBe(true)
                return { previousTarget, currentTarget }
            } finally { await observer.detach() }
        },
        async trigger(page: Page): Promise<void> {
            await page.bringToFront()
            // The experimental action command takes a tab target, not the tab's renderer page target.
            const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
            const matches = targetInfos.filter(target => target.url === page.url())
            expect(matches, 'Action needs the unique real tab target').toHaveLength(1)
            await cdp.send('Extensions.triggerAction', { id: extensionId, targetId: matches[0]!.targetId })
        },
        async panel(windowId: number): Promise<NativeSidePanel> {
            const { targetInfos } = await cdp.send('Target.getTargets')
            for (const target of targetInfos.filter(target => target.url === `chrome-extension://${extensionId}/sidepanel.html`)) {
                const existing = [...panels].find(panel => panel.targetId === target.targetId)
                const panel = existing ?? await attachPanel(cdp, target.targetId)
                if (panel.windowId === windowId) {
                    panels.add(panel)
                    await expect.poll(() => panel.evaluate<boolean>('!!document.querySelector("#workbench-input")')).toBe(true)
                    return panel
                }
                if (!existing) await panel.detach()
            }
            throw new Error('No native side panel for the requested browser window')
        },
        async dispose(): Promise<void> {
            for (const panel of panels) await panel.detach()
            panels.clear()
            await cdp.detach()
        },
    }
}
