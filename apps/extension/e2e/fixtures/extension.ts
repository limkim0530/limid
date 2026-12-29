import { agreeOnInstall, installedOptions } from './consent'
import { waitForFrameKernelReady } from './frame-context'
import { chromium, expect, test as base, type BrowserContext, type Locator, type Page, type Worker } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { startFixtureServer, type FixtureProtocol, type FixtureServer } from './fixture-server'
import { launchNativeQuickContext, closeNativeQuickContext } from './native-quick-window'

const EXTENSION_DIR = resolve(import.meta.dirname, '../../.output/chrome-mv3-e2e')

/** Mirrors `ReasoningSelection` from contracts without importing runtime code into the Playwright process. */
export type FixtureReasoning =
    | { mode: 'provider-default' }
    | { mode: 'disabled' }
    | { mode: 'effort'; value: string }
    | { mode: 'budget'; tokens: number }

export interface ConfigureProviderOptions {
    apiKey: string
    model?: string
    /** Defaults to openai-chat. */
    protocol?: FixtureProtocol
    reasoning?: FixtureReasoning
    /** Stored dialect; defaults to `custom`. `custom-bearer` exercises the Anthropic Bearer gateway. */
    dialect?: 'standard' | 'custom' | 'custom-bearer'
    /** Path prefix inserted before the protocol path, selecting a fixture-server misbehaviour. */
    basePath?: '/gemini-shaped' | '/html'
    /** Stored `sites.excluded`; omitted parameters choose explicit current defaults. */
    excludedSites?: string[]
    /** Stored `appearance.theme`; defaults to system. */
    theme?: 'system' | 'light' | 'dark'
    /** Stored `appearance.language`; defaults to auto. */
    language?: 'auto' | 'en' | 'zh-CN'
    fontSize?: 'default' | 'large'
    density?: 'comfortable' | 'compact'
    /** Stored `selection.inputControls`; defaults to true. */
    inputControls?: boolean
    /** Stored `selection.autoOpen`; defaults to false. */
    autoOpen?: boolean
    /** Creates a complete current `quickCard` group with explicit defaults for omitted parameters. */
    quickCard?: { layout?: 'standard' | 'compact'; startPinned?: boolean; placement?: 'selection' | 'remembered' }
    /** Creates a complete current `ocr` group; defaults to Chinese + English on this device. */
    ocr?: { language?: 'zh-Hans+en' | 'en'; model?: { providerId: string; modelId: string }; useModel?: true }
}

const DEFAULT_MODELS: Record<FixtureProtocol, string> = {
    'openai-chat': 'gpt-4o-mini',
    'openai-responses': 'gpt-5.1',
    'anthropic-messages': 'claude-opus-5',
    'gemini-generate-content': 'gemini-3.8-flash',
}

export interface ExtensionFixtures {
    /** Whether the user agreed to the first-use notice already; off only for the tests of the notice itself. */
    consented: boolean
    /** Opt in only for native bfcache tests; all other tests keep Chromium's original defaults. */
    backForwardCache: boolean
    /** Only native activity cases opt in; their own visible-document facts are never emulated. */
    nativePageActivity: boolean
    /** Opt in only for native action CDP tests; this debugging flag never enters the extension manifest. */
    nativeSidePanel: boolean
    context: BrowserContext
    extensionId: string
    serviceWorker: Worker
    server: FixtureServer
    /** Write settings straight into trusted storage through an extension page. */
    configureProvider: (options: ConfigureProviderOptions) => Promise<void>
    clearSettings: () => Promise<void>
    /** Store a value the worker refuses to read: the version marker of an early development format. */
    corruptSettings: () => Promise<void>
    openFixturePage: (name?: string) => Promise<Page>
}

/** Observe the actual first policy application in the extension's isolated world; do not replay a selection. */
export async function waitForKernelReady(page: Page, extensionId: string): Promise<void> {
    await waitForFrameKernelReady(page, page.mainFrame(), extensionId)
}

async function inOptionsPage<R>(context: BrowserContext, extensionId: string, run: (page: Page) => Promise<R>): Promise<R> {
    const url = `chrome-extension://${extensionId}/options.html`
    const existing = context.pages().find(page => page.url() === url || page.url().startsWith(`${url}#`))
    if (existing) return run(existing)
    const page = await context.newPage()
    try {
        await page.goto(url)
        return await run(page)
    } finally {
        await page.close()
    }
}

/**
 * Headless full Chromium throttles inactive tabs' compositor frames to 1 Hz unless a video consumer
 * is attached (which Playwright tracing normally provides via screencast). Keep non-native tests
 * unthrottled without recording screenshots or DOM snapshots.
 */
function keepBackgroundPagesUnthrottled(context: BrowserContext): () => void {
    const seen = new WeakSet<Page>()
    const attach = (page: Page): void => {
        if (seen.has(page) || page.isClosed()) return
        seen.add(page)
        void context.newCDPSession(page).then(async (cdp) => {
            cdp.on('Page.screencastFrame', ({ sessionId }) => {
                void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined)
            })
            await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 1, maxHeight: 1, everyNthFrame: 100000 })
        }).catch(() => undefined)
    }
    for (const page of context.pages()) attach(page)
    context.on('page', attach)
    return () => { context.off('page', attach) }
}

export const test = base.extend<ExtensionFixtures>({
    consented: [true, { option: true }],
    backForwardCache: [false, { option: true }],
    nativePageActivity: [false, { option: true }],
    nativeSidePanel: [false, { option: true }],
    context: async ({ consented, locale, colorScheme, backForwardCache, nativePageActivity, nativeSidePanel }, use, testInfo) => {
        const nativeRoot = resolve('.output/native-activity')
        if (nativePageActivity) mkdirSync(nativeRoot, { recursive: true })
        const profileRoot = nativePageActivity ? nativeRoot : resolve(tmpdir())
        const userDataDir = mkdtempSync(join(profileRoot, 'limid-e2e-'))
        if (nativePageActivity) await testInfo.attach('Limid-native-profile', { body: JSON.stringify({ profile: userDataDir, noDefaults: true }), contentType: 'application/json' })
        const cleanupTarget = resolve(userDataDir)
        if (!cleanupTarget.startsWith(profileRoot + sep) || !basename(cleanupTarget).startsWith('limid-e2e-')) {
            throw new Error('Refusing to remove an unexpected test profile path')
        }
        const context = nativePageActivity ? await launchNativeQuickContext(userDataDir, EXTENSION_DIR, locale ?? 'en-US', backForwardCache) : await chromium.launchPersistentContext(userDataDir, {
            channel: 'chromium',
            headless: true,
            locale: locale ?? 'en-US',
            colorScheme,
            ...(backForwardCache ? { ignoreDefaultArgs: ['--disable-back-forward-cache'] } : {}),
            args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`, `--lang=${locale ?? 'en-US'}`, ...(nativeSidePanel ? ['--enable-unsafe-extension-debugging'] : [])],
        })
        const detachUnthrottle = !nativePageActivity && !backForwardCache ? keepBackgroundPagesUnthrottled(context) : undefined
        try {
            // Fresh-profile installation opens Options. Wait for its navigation before opening a fixture page.
            if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker')
            await (consented ? agreeOnInstall(context) : installedOptions(context))
            await use(context)
        } finally {
            detachUnthrottle?.()
            if (nativePageActivity) await closeNativeQuickContext(context)
            else await context.close()
            rmSync(cleanupTarget, { recursive: true, force: true, ...(nativePageActivity ? { maxRetries: 10, retryDelay: 100 } : {}) })
        }
    },
    serviceWorker: async ({ context, nativePageActivity }, use) => {
        let [worker] = context.serviceWorkers()
        if (nativePageActivity) {
            const currentWorker = (candidate: Worker): boolean => candidate.url().startsWith('chrome-extension://') && new URL(candidate.url()).pathname === '/background.js'
            worker = context.serviceWorkers().find(currentWorker) ?? await context.waitForEvent('serviceworker', { predicate: currentWorker })
        } else worker ??= await context.waitForEvent('serviceworker')
        await use(worker)
    },
    extensionId: async ({ serviceWorker }, use) => {
        await use(serviceWorker.url().split('/')[2] ?? '')
    },
    // eslint-disable-next-line no-empty-pattern
    server: async ({}, use) => {
        const server = await startFixtureServer()
        await use(server)
        await server.close()
    },
    configureProvider: async ({ context, extensionId, server }, use) => {
        await use(async ({ apiKey, protocol = 'openai-chat', model = DEFAULT_MODELS[protocol], reasoning, dialect = 'custom', basePath = '', excludedSites, theme, language, fontSize, density, inputControls, autoOpen, quickCard, ocr }) => {
            await inOptionsPage(context, extensionId, async (page) => {
                // Stored shape only (schemaVersion 2). The base URL follows each protocol's SDK convention; the dialect
                // appends the version path itself (the two OpenAI protocols take `{base}/v1`). The current feature groups
                // are always explicit; negative inputs are separate.
                const baseUrl = protocol === 'openai-chat' || protocol === 'openai-responses' ? `${server.baseUrl}${basePath}/v1` : `${server.baseUrl}${basePath}`
                await page.evaluate(
                    async ({ apiKey, model, baseUrl, protocol, dialect, reasoning, excludedSites, theme, language, fontSize, density, inputControls, autoOpen, quickCard, ocr }) => {
                        const builtin = (kind: string): unknown => ({ outputRenderingFormat: 'inherit' as const, id: kind, kind, name: kind === 'big-bang' ? 'Big Bang' : kind === 'make-sentences' ? 'Make Sentences' : kind.charAt(0).toUpperCase() + kind.slice(1), overrides: [] })
                        await chrome.storage.local.set({
                            // The e2e Options build downloads the catalog from here instead of models.dev.
                            e2eCatalogUrl: `${baseUrl.replace(/\/v1$/, '')}/models-dev/api.json`,
                            settings: {
                                schemaVersion: 3,
                                revision: 0,
                                defaultProviderId: 'e2e',
                                providers: [
                                    {
                                        id: 'e2e',
                                        name: 'E2E provider',
                                        protocol,
                                        dialect,
                                        baseUrl,
                                        apiKey,
                                        defaultModelId: model,
                                        models: [{ id: model, generationPreferences: { reasoning: reasoning ?? { mode: 'provider-default' } } }],
                                    },
                                ],
                                actions: ['translate', 'polish', 'summarize', 'analyze', 'big-bang', 'make-sentences'].map(builtin),
                                translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
                                history: { enabled: true, maxItems: 1000 },
                                speech: { rate: 1, voices: [] },
                                rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
                                vocabulary: { dictionaryMode: true, autoCollect: false, highlight: false },
                                sites: { excluded: excludedSites ?? [], included: [], mode: 'exclude', paused: false, overrides: [] },
                                appearance: { theme: theme ?? 'system', language: language ?? 'auto', fontSize: fontSize ?? 'default', density: density ?? 'comfortable', accentColor: null },
                                selection: { inputControls: inputControls ?? true, autoOpen: autoOpen ?? false },
                                quickCard: { layout: quickCard?.layout ?? 'standard', startPinned: quickCard?.startPinned ?? false, placement: quickCard?.placement ?? 'selection' },
                                ocr: { ...ocr, language: ocr?.language ?? 'zh-Hans+en' },
                            },
                        })
                    },
                    { apiKey, model, baseUrl, protocol, dialect, reasoning, excludedSites, theme, language, fontSize, density, inputControls, autoOpen, quickCard, ocr }
                )
            })
        })
    },
    clearSettings: async ({ context, extensionId }, use) => {
        await use(async () => {
            await inOptionsPage(context, extensionId, async (page) => {
                await page.evaluate(async () => { await chrome.storage.local.remove(Object.keys(await chrome.storage.local.get(null)).filter((key) => key !== 'consent')) })
            })
        })
    },
    corruptSettings: async ({ context, extensionId }, use) => {
        await use(async () => {
            await inOptionsPage(context, extensionId, async (page) => {
                await page.evaluate(() => chrome.storage.local.set({ settings: { schemaVersion: 1 } }))
            })
        })
    },
    openFixturePage: async ({ context, server, extensionId }, use) => {
        await use(async (name = 'basic') => {
            const page = await context.newPage()
            await page.goto(server.pageUrl(name))
            await waitForKernelReady(page, extensionId)
            return page
        })
    },
})

export { expect } from '@playwright/test'

/** Select by projected ID so duplicate custom action names remain unambiguous. */
export async function chooseQuickAction(card: Locator, id: string): Promise<void> {
    await card.locator('.ai-card__picker').click()
    await card.locator(`.ai-card__menu button[data-value="${id}"]`).click()
}

/** Open the Panel task options before interacting with its selects. */
export async function openTaskOptions(scope: Page | Locator): Promise<void> {
    const panelTrigger = scope.locator('.task-options-trigger')
    // `.workbench` is there before its content. Without this, a panel that still starts was left closed without an error.
    await expect(panelTrigger).toBeVisible()
    if (await panelTrigger.getAttribute('aria-expanded') === 'false') await panelTrigger.click()
}

export async function openResultOptions(scope: Page | Locator): Promise<void> {
    const trigger = scope.locator('.result-options-trigger')
    if (await trigger.getAttribute('aria-expanded') === 'false') await trigger.click()
}

/** Follow actual native Tab order through disclosed fields; never force the target's focus. */
export async function tabToControl(page: Page, control: Locator): Promise<void> {
    for (let step = 0; step < 12; step += 1) {
        await page.keyboard.press('Tab')
        if (await control.evaluate(node => (node.getRootNode() as Document | ShadowRoot).activeElement === node)) return
    }
    await expect(control).toBeFocused()
}

export async function retryTranslation(scope: Page | Locator): Promise<void> {
    const stop = scope.getByRole('button', { name: 'Stop', exact: true })
    if (await stop.isVisible()) await stop.click()
    await scope.getByRole('button', { name: /^(Retry|Translate again)$/ }).click()
}

type WorkerMarkerProbe = { status: 'read'; present: boolean } | { status: 'unavailable' | 'pending' }
const workerMarkerReads = new WeakMap<Worker, Promise<boolean>>()

/** A closing Worker can leave evaluate pending; keep the poll live without treating a timeout as proof. */
function probeWorkerMarker(worker: Worker): Promise<WorkerMarkerProbe> {
    let read = workerMarkerReads.get(worker)
    if (!read) {
        read = worker.evaluate(() => '__limidE2EBeforeStop' in globalThis)
        workerMarkerReads.set(worker, read)
        const currentRead = read
        const clear = () => { if (workerMarkerReads.get(worker) === currentRead) workerMarkerReads.delete(worker) }
        void read.then(clear, clear)
    }
    return new Promise((resolve) => {
        const deadline = setTimeout(() => resolve({ status: 'pending' }), 200)
        void read.then((present) => { clearTimeout(deadline); resolve({ status: 'read', present }) }, () => { clearTimeout(deadline); resolve({ status: 'unavailable' }) })
    })
}

/** Stop the actual MV3 worker, without reloading the extension or clearing session storage. */
export async function stopExtensionWorker(context: BrowserContext, worker: Worker, _page: Page): Promise<void> {
    const inspector = await context.newPage()
    let closed = false
    const onClosed = () => { closed = true }
    worker.on('close', onClosed)
    try {
        await worker.evaluate(() => { Object.assign(globalThis, { __limidE2EBeforeStop: true }) })
        await inspector.goto('chrome://serviceworker-internals/')
        await inspector.getByRole('button', { name: 'Stop', exact: true }).click()
        // An open extension page reconnects its ports as soon as they drop and wakes the worker
        // again, so "STOPPED" may be visible for only a few milliseconds. Accept either proof that
        // the worker really stopped: the internals page saying so, or the marker set above being gone.
        await expect.poll(async () => {
            if (closed) return true
            if (await inspector.locator('body', { hasText: 'Running Status: STOPPED' }).count() > 0) return true
            return workerLostMarker(context, worker)
        }).toBe(true)
    } finally {
        worker.off('close', onClosed)
        await inspector.close()
    }
}

export async function expectFreshWorker(context: BrowserContext, previous: Worker): Promise<void> {
    await expect.poll(async () => {
        const current = context.serviceWorkers().filter((worker) => worker.url() === previous.url()).at(-1)
        if (!current) return false
        const marker = await probeWorkerMarker(current)
        return marker.status === 'read' && !marker.present
    }).toBe(true)
}

/** True once no live worker for the URL still carries the marker set before Stop was clicked. */
async function workerLostMarker(context: BrowserContext, previous: Worker): Promise<boolean> {
    const current = context.serviceWorkers().filter((worker) => worker.url() === previous.url()).at(-1)
    if (!current) return true
    const marker = await probeWorkerMarker(current)
    return marker.status === 'unavailable' || (marker.status === 'read' && !marker.present)
}

/**
 * For tests that load the side panel in a tab. "Open in side panel" would also open Chrome's own panel in that window;
 * a task goes to whichever of the two asks first, and the other one stays as it was.
 */
export async function keepPanelInTab(context: BrowserContext): Promise<void> {
    const worker = context.serviceWorkers()[0]
    if (!worker) throw new Error('No extension Worker')
    await worker.evaluate(() => { Object.defineProperty(chrome.sidePanel, 'open', { configurable: true, value: async () => undefined }) })
}

/** Select the full text content of an element with the mouse. */
export async function selectElementText(page: Page, selector: string): Promise<void> {
    await page.bringToFront()
    const box = await page.locator(selector).boundingBox()
    if (!box) {
        throw new Error(`No bounding box for ${selector}`)
    }
    await page.mouse.move(box.x + 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
}

/**
 * Drag with the mouse along the first line of a text control, from `fromX` to `toX` (offsets inside the control), and
 * return the viewport point where the button was released. Any range the control kept from an earlier selection is
 * collapsed first, so the press starts a new selection instead of dragging the old text.
 */
export async function dragSelectInControl(page: Page, selector: string, fromX: number, toX: number): Promise<{ x: number; y: number }> {
    await page.bringToFront()
    const control = page.locator(selector)
    const box = await control.boundingBox()
    if (!box) {
        throw new Error(`No bounding box for ${selector}`)
    }
    await control.evaluate((element) => { (element as HTMLTextAreaElement | HTMLInputElement).setSelectionRange(0, 0) })
    const y = box.y + Math.min(12, box.height / 2)
    await page.mouse.move(box.x + fromX, y)
    await page.mouse.down()
    await page.mouse.move(box.x + toX, y, { steps: 8 })
    await page.mouse.up()
    return { x: box.x + toX, y }
}

/**
 * Programmatic selection inside a text control, as a keyboard or script would leave it, followed by a `pointerup`
 * at the control's centre so the kernel evaluates it. Returns the point of that `pointerup`.
 */
export async function selectControlText(page: Page, selector: string, start: number, end: number): Promise<{ x: number; y: number }> {
    const control = page.locator(selector)
    const box = await control.boundingBox()
    if (!box) {
        throw new Error(`No bounding box for ${selector}`)
    }
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await control.evaluate((element, { start, end, point }) => {
        const field = element as HTMLTextAreaElement | HTMLInputElement
        field.focus()
        field.setSelectionRange(start, end)
        field.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, cancelable: true, button: 0, pointerType: 'mouse', isPrimary: true, clientX: point.x, clientY: point.y }))
    }, { start, end, point })
    return point
}

/** The selected slice of a text control's value. */
export function selectedControlText(page: Page, selector: string): Promise<string> {
    return page.locator(selector).evaluate((element) => {
        const field = element as HTMLTextAreaElement | HTMLInputElement
        return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
    })
}

/**
 * Resize and wait for the page's `resize` event. Chromium dispatches it a frame or more after `setViewportSize`
 * returns, and the kernel hides its trigger on resize, so a synchronous selection made in between can lose it.
 */
export async function resizeViewport(page: Page, size: { width: number; height: number }): Promise<void> {
    const resized = await page.evaluateHandle(() => ({ done: new Promise<void>((resolve) => { addEventListener('resize', () => resolve(), { once: true }) }) }))
    await page.setViewportSize(size)
    await resized.evaluate((handle) => handle.done)
}

export const trigger = (page: Page) => page.locator('limid-trigger .ai-trigger')
export const triggerHost = (page: Page) => page.locator('limid-trigger')
export const card = (page: Page) => page.locator('limid-quick-ui .ai-card')

/** Settle the optional controls and their actual geometry before freezing a whole-card snapshot. */
export async function waitForQuickSizing(page: Page): Promise<void> {
    await expect(card(page).locator('.ai-card__size')).toBeEnabled()
    await expect.poll(() => card(page).evaluate(node => {
        const root = node.getRootNode(), host = root instanceof ShadowRoot ? root.host : node
        const box = host.getBoundingClientRect(), values = node.querySelector('.ai-size-panel output')?.textContent?.match(/\d+/g)
        return values?.[0] === String(Math.round(box.width)) && values[1] === String(Math.round(box.height))
    })).toBe(true)
}
