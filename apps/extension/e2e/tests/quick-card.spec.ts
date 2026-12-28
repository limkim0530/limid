import { choosePageSelect } from '../fixtures/page-controls'
import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import type { Settings } from '@limid/contracts'
import type { BrowserContext, Locator, Page, Worker } from '@playwright/test'
import { card, dragSelectInControl, expect, keepPanelInTab, resizeViewport, selectElementText, test, trigger, retryTranslation } from '../fixtures/extension'
import { recordContentSpeech } from '../fixtures/inline-speech'
import { commonMessages } from '../../src/i18n/messages/common'
import { quickMessages } from '../../src/i18n/messages/quick'
import { contextualLookupText } from '../../src/features/contextual-lookup/contextual-lookup-messages'
import { expectQuickOriginal } from '../fixtures/quick-original'
import { timerClock, type TimerClock } from '../fixtures/timer-clock'
import { waitForFramePolicyApplication } from '../fixtures/frame-context'

/** Translate on selection, pinned and movable cards, the compact layout and long selections. */

async function clear(page: Page): Promise<void> {
    await page.mouse.click(5, 5)
    await page.evaluate(() => { document.getSelection()?.removeAllRanges() })
}

async function openCard(page: Page, selector = '#para'): Promise<void> {
    await clear(page)
    await selectElementText(page, selector)
    await expect(trigger(page)).toBeVisible()
    await trigger(page).click()
    await expect(card(page)).toBeVisible()
}

/** Nothing opens on its own: the trigger offers the selection and no request goes out. */
async function expectTriggerOnly(page: Page, requests: () => number, before: number, clock: TimerClock): Promise<void> {
    await expect(trigger(page)).toBeVisible()
    await clock.runFor(700)
    await expect(card(page)).toHaveCount(0)
    expect(requests()).toBe(before)
}

for (const pinned of [false, true]) test(`reloading the extension retires an open card with pin=${pinned} without an error`, async ({ configureProvider, context, openFixturePage }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await openFixturePage('card')
    // Every world of the page, the content script's included.
    const inspector = await context.newCDPSession(page), errors: string[] = []
    inspector.on('Runtime.exceptionThrown', ({ exceptionDetails }) => { errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text) })
    await inspector.send('Runtime.enable')
    await openCard(page)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    if (pinned) await card(page).locator('.ai-card__pin').click()
    const options = context.pages().find(other => other.url().endsWith('/options.html'))!, closed = options.waitForEvent('close')
    // The reload closes this page, sometimes before it can answer.
    await options.evaluate(() => { chrome.runtime.reload() }).catch(() => undefined)
    await closed
    await expect(card(page)).toBeVisible()
    // The old card finds out on its next render.
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')) })
    await expect(page.locator('limid-quick-ui')).toHaveCount(0)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(errors).toEqual([])
})

async function optionsPage(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'selection')
    await expect(page.getByRole('heading', { name: 'Selection and card', exact: true })).toBeVisible()
    return page
}

async function save(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()
}

interface StoredState { position: { version: number; x: { edge: string; offset: number }; y: { edge: string; offset: number } } | undefined; revision: number | undefined }
const stored = (worker: Worker): Promise<StoredState> =>
    worker.evaluate(async () => {
        const items = await chrome.storage.local.get(['quickCardPosition', 'settings'])
        const state: StoredState = { position: items.quickCardPosition as StoredState['position'], revision: (items.settings as { revision?: number } | undefined)?.revision }
        return state
    })

/** The card's distance from the right and bottom edges of the viewport. */
async function cornerGap(page: Page): Promise<{ right: number; bottom: number }> {
    const box = await card(page).boundingBox()
    const viewport = page.viewportSize()
    if (!box || !viewport) throw new Error('no card box')
    return { right: viewport.width - box.x - box.width, bottom: viewport.height - box.y - box.height }
}

/** Read only current storage, including the actual rows; displaying tools must not write anything. */
async function readingSnapshot(worker: Worker) {
    return worker.evaluate(async () => {
        const opening = indexedDB.open('limid', 3)
        opening.onupgradeneeded = () => { opening.transaction?.abort() }
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
            opening.onsuccess = () => { resolve(opening.result) }
            opening.onerror = () => { reject(new Error('Could not read the current database', { cause: opening.error })) }
        })
        try {
            const transaction = database.transaction(['history', 'vocabulary'], 'readonly')
            const rows = (name: string) => new Promise<unknown[]>((resolve, reject) => {
                const request = transaction.objectStore(name).getAll()
                request.onsuccess = () => { resolve(request.result as unknown[]) }
                request.onerror = () => { reject(new Error('Could not read the current rows', { cause: request.error })) }
            })
            const [history, vocabulary, local, session, permissions] = await Promise.all([
                rows('history'), rows('vocabulary'), chrome.storage.local.get(null), chrome.storage.session.get(null), chrome.permissions.getAll(),
            ])
            return { history, vocabulary, local, session, permissions }
        } finally { database.close() }
    })
}

/** Focus and scroll the real control; inspect every clipping ancestor, including the controls scrollport. */
async function reachable(target: Locator, page: Page): Promise<void> {
    await target.scrollIntoViewIfNeeded()
    await target.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(target).toBeFocused()
    await target.evaluate(node => node.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    const geometry = await target.evaluate(node => {
        const rect = node.getBoundingClientRect(), clipped: string[] = []
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent), box = parent.getBoundingClientRect()
            if (/(auto|scroll|hidden|clip)/.test(style.overflowX) && (rect.left < box.left + parent.clientLeft - 1 || rect.right > box.left + parent.clientLeft + parent.clientWidth + 1)) clipped.push(parent.className)
            if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
                if (rect.top < box.top + parent.clientTop - 1 || rect.bottom > box.top + parent.clientTop + parent.clientHeight + 1) clipped.push(parent.className)
            }
        }
        return { tag: node.tagName, className: node.getAttribute('class') ?? '', label: node.getAttribute('aria-label') ?? node.textContent?.trim(), x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, height: rect.height, viewport: { width: innerWidth, height: innerHeight }, clipped, icon: !!node.closest('.ai-card__header'), focusVisible: node.matches(':focus-visible'), outline: getComputedStyle(node).outlineWidth }
    })
    expect(geometry.clipped, JSON.stringify(geometry)).toEqual([])
    expect(geometry.x).toBeGreaterThanOrEqual(0)
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport.width)
    expect(geometry.y).toBeGreaterThanOrEqual(0)
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport.height)
    if (geometry.className.split(' ').includes('ai-card__size')) expect([geometry.right - geometry.x, geometry.height]).toEqual([14, 14])
    else expect(geometry.height).toBeGreaterThanOrEqual(geometry.icon ? 24 : 28)
    expect(geometry.focusVisible).toBe(true)
    expect(Number.parseFloat(geometry.outline)).toBeGreaterThanOrEqual(2)
}

test.describe('selection card', () => {
    test('opens the card straight from a mouse selection, once per gesture, and keeps the trigger for everything else', async ({ configureProvider, openFixturePage, server, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', autoOpen: true })
        const page = await openFixturePage('card')
        const clock = await timerClock(page, extensionId, { delays: [300, 500], frames: true })
        const requests = (): number => server.requests.length
        await selectElementText(page, '#para')
        await clock.runFor(299); await expect(card(page)).toHaveCount(0); expect(requests()).toBe(0); await clock.runFor(1)
        await expect(card(page)).toBeVisible()
        await expect(trigger(page)).toHaveCount(0)
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expect(card(page)).toHaveAccessibleName('Limid')
        expect(requests()).toBe(1)

        // A page control that keeps the selection: the card closes as before, the unchanged selection only gets the trigger.
        await page.locator('#keep').click()
        await expectTriggerOnly(page, requests, 1, clock)
        // A click on the selected text collapses it; nothing opens either.
        await page.locator('#para').click()
        await clock.runFor(700)
        await expect(card(page)).toHaveCount(0)
        expect(requests()).toBe(1)

        // A triple click passes through a double-click word; only the paragraph is requested.
        await clear(page)
        await page.locator('#second').click({ clickCount: 3 })
        await clock.runFor(300)
        await expectQuickOriginal(card(page), 'A second sentence for the pinned card.')
        await clock.runFor(800)
        await expect.poll(requests).toBe(2)
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        // A double click on its own opens after the longer wait.
        await clear(page)
        await page.locator('#para').dblclick({ position: { x: 20, y: 10 } })
        await clock.runFor(499); expect(requests()).toBe(2); await clock.runFor(1)
        await expectQuickOriginal(card(page), 'The')
        await expect.poll(requests).toBe(3)
        await expect(card(page)).toHaveAttribute('data-status', 'completed')

        // Keyboard selections, text fields, editable regions, long paragraphs and punctuation keep the trigger.
        await clear(page)
        await page.keyboard.press('Control+A')
        await expectTriggerOnly(page, requests, 3, clock)
        await clear(page)
        await dragSelectInControl(page, '#ta', 4, 120)
        await expectTriggerOnly(page, requests, 3, clock)
        await clear(page)
        await selectElementText(page, '#editable')
        await expectTriggerOnly(page, requests, 3, clock)
        await clear(page)
        await page.locator('#long').click({ clickCount: 3, position: { x: 20, y: 10 } })
        await expectTriggerOnly(page, requests, 3, clock)
        await clear(page)
        await selectElementText(page, '#punct')
        await expectTriggerOnly(page, requests, 3, clock)
        await clock.dispose()
    })

    test('shows an explicit language pair in the compact title when the current request supplies it', async ({ configureProvider, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { layout: 'compact' } })
        await serviceWorker.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.translation.sourceLanguage = 'en'
            settings.revision += 1
            await chrome.storage.local.set({ settings })
        })
        const page = await openFixturePage('card')
        await openCard(page)
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__direction')).toHaveText('English → Simplified Chinese')
        await expect(card(page).locator('.ai-card__handle')).toHaveAttribute('title', 'English → Simplified Chinese')
        expect(server.requests).toHaveLength(1)
    })

    test('turns translate on selection on from Options and off for one site', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await optionsPage(context, extensionId)
        await options.getByRole('checkbox', { name: 'Translate as soon as text is selected (no trigger button)', exact: true }).check()
        await chooseGeneralGroup(options, 'sites')
        const sites = options.getByRole('region', { name: 'Site settings', exact: true })
        await sites.getByRole('textbox', { name: 'Site for preferences', exact: true }).fill('127.0.0.1/pages/card')
        await sites.getByRole('button', { name: 'Add site preference', exact: true }).click()
        await choosePageSelect(sites.getByRole('group', { name: '127.0.0.1/pages/card', exact: true }).getByRole('combobox', { name: 'Translate on selection', exact: true }), 'false')
        await save(options)

        const page = await openFixturePage('card')
        const clock = await timerClock(page, extensionId, { delays: [300, 500], frames: true })
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await clock.runFor(700)
        await expect(card(page)).toHaveCount(0)
        await clock.dispose()
        const other = await openFixturePage('basic')
        await selectElementText(other, '#para')
        await expect(card(other)).toBeVisible()
        await expect(trigger(other)).toHaveCount(0)
    })

    test('a pinned card stays through outside clicks and the page Escape, refreshes in place and stops the old request', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('card')
        server.holdNextStream()
        await openCard(page)
        await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
        await card(page).getByRole('button', { name: 'Pin card', exact: true }).click()
        await expect(card(page).getByRole('button', { name: 'Unpin card', exact: true })).toHaveAttribute('aria-pressed', 'true')
        const before = await card(page).boundingBox()
        await clear(page)
        await page.keyboard.press('Escape')
        await expect(card(page)).toBeVisible()

        await selectElementText(page, 'h1')
        await trigger(page).click()
        await expectQuickOriginal(card(page), 'Card fixture')
        await expect(page.locator('limid-quick-ui')).toHaveCount(1)
        await expect.poll(() => server.requests[0]?.aborted, { timeout: 5_000 }).toBe(true)
        await expect.poll(() => server.requests.length).toBe(2)
        // The refreshed card stays where it was and stays pinned.
        expect((await card(page).boundingBox())?.x).toBe(before?.x)
        expect((await card(page).boundingBox())?.y).toBe(before?.y)
        await expect(card(page).getByRole('button', { name: 'Unpin card', exact: true })).toBeVisible()

        // Escape inside the card closes it; the next selection opens a new, unpinned card.
        await card(page).getByRole('button', { name: 'Unpin card', exact: true }).focus()
        await page.keyboard.press('Escape')
        await expect(card(page)).toHaveCount(0)
        await openCard(page, '#second')
        await expect(card(page).getByRole('button', { name: 'Pin card', exact: true })).toHaveAttribute('aria-pressed', 'false')
    })

    test('keeps a pinned card through SPA navigation and closes it on an excluded path', async ({ configureProvider, openFixturePage, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', quickCard: { startPinned: true }, excludedSites: ['127.0.0.1/pages/private/*'] })
        const page = await openFixturePage('card')
        await openCard(page)
        await expect(card(page).getByRole('button', { name: 'Unpin card', exact: true })).toBeVisible()
        const beforePush = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId)
        await page.evaluate(() => { history.pushState({}, '', '/pages/card/next') })
        const afterPush = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId, { afterSerial: beforePush.serial, enabled: true })
        await expect(card(page)).toBeVisible()
        await page.evaluate(() => { history.back() })
        await expect(page).toHaveURL(/\/pages\/card$/)
        await waitForFramePolicyApplication(page, page.mainFrame(), extensionId, { afterSerial: afterPush.serial, enabled: true })
        await expect(card(page)).toBeVisible()
        // Selections still work on the new path and refresh the kept card.
        await selectElementText(page, 'h1')
        await trigger(page).click()
        await expectQuickOriginal(card(page), 'Card fixture')
        await expect(page.locator('limid-quick-ui')).toHaveCount(1)
        await page.evaluate(() => { history.pushState({}, '', '/pages/private/editor') })
        await expect(card(page)).toHaveCount(0)
    })

    test('remembers where the card was dragged across reloads and tabs, moves with the keyboard and keeps the title bar on screen', async ({ configureProvider, openFixturePage, serviceWorker, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', quickCard: { placement: 'remembered' } })
        const revision = (await stored(serviceWorker)).revision
        const page = await openFixturePage('card')
        await openCard(page)
        // The remembered anchor is measured for the completed card, after its resize observer has run.
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await page.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())) }))
        const header = await card(page).locator('.ai-card__handle').boundingBox()
        const viewport = page.viewportSize()
        if (!header || !viewport) throw new Error('no header')
        await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2)
        await page.mouse.down()
        await page.mouse.move(viewport.width - 60, viewport.height - 40, { steps: 10 })
        await page.mouse.up()
        await expect.poll(async () => (await stored(serviceWorker)).position).toMatchObject({ version: 1, x: { edge: 'right' }, y: { edge: 'bottom' } })
        const anchor = (await stored(serviceWorker)).position!
        // The position is UI state: the settings revision did not move.
        expect((await stored(serviceWorker)).revision).toBe(revision)
        const dragged = await cornerGap(page)
        expect(Math.abs(dragged.right - anchor.x.offset)).toBeLessThanOrEqual(1)
        expect(Math.abs(dragged.bottom - anchor.y.offset)).toBeLessThanOrEqual(1)

        await page.reload()
        await openCard(page)
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        const reopened = await cornerGap(page)
        expect(Math.abs(reopened.right - anchor.x.offset)).toBeLessThanOrEqual(1)
        expect(Math.abs(reopened.bottom - anchor.y.offset)).toBeLessThanOrEqual(1)

        const other = await openFixturePage('basic')
        await openCard(other)
        await expect(card(other)).toHaveAttribute('data-status', 'completed')
        await expect.poll(async () => {
            const elsewhere = await cornerGap(other)
            return Math.max(Math.abs(elsewhere.right - anchor.x.offset), Math.abs(elsewhere.bottom - anchor.y.offset))
        }).toBeLessThanOrEqual(1)

        // Arrow keys on the focused handle move the card; the page neither scrolls nor shows the trigger.
        await other.evaluate(() => { document.body.style.minHeight = '3000px' })
        const handle = card(other).getByRole('button', { name: 'Move card (arrow keys)', exact: true })
        const clock = await timerClock(other, extensionId, { delays: [150, 500], frames: true })
        await handle.focus()
        const start = await card(other).boundingBox()
        await other.keyboard.press('ArrowLeft')
        await other.keyboard.press('Shift+ArrowUp')
        const moved = await card(other).boundingBox()
        expect(Math.round((start?.x ?? 0) - (moved?.x ?? 0))).toBe(16)
        expect(Math.round((start?.y ?? 0) - (moved?.y ?? 0))).toBe(64)
        expect(await other.evaluate(() => scrollY)).toBe(0)
        await clock.runFor(650)
        await expect(trigger(other)).toHaveCount(0)
        await clock.dispose()

        // A short window keeps the whole title bar on screen.
        await other.keyboard.press('Escape')
        await resizeViewport(other, { width: 800, height: 240 })
        await openCard(other)
        const short = await card(other).locator('.ai-card__header').boundingBox()
        expect(short?.y).toBeGreaterThanOrEqual(0)
        expect((short?.y ?? 0) + (short?.height ?? 0)).toBeLessThanOrEqual(240)
        expect(((await card(other).boundingBox())?.height ?? 0)).toBeLessThanOrEqual(240 - 16 + 1)
    })

    test('copies and reads in compact, expands without a new request, and keeps recovery accessible', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', quickCard: { layout: 'compact' } })
        const page = await openFixturePage('card')
        const speech = await recordContentSpeech(context, page, extensionId)
        await openCard(page)
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expect(card(page).locator('.ai-card__text')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        await expect(card(page).locator('.ai-card__source')).toHaveCount(0)
        await card(page).getByRole('button', { name: 'Copy', exact: true }).click()
        await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        await card(page).getByRole('button', { name: 'Listen', exact: true }).click()
        expect(await speech.calls()).toEqual([expect.objectContaining({ text: '敏捷的棕色狐狸跳过了懒狗。' })])
        expect(Math.round((await card(page).boundingBox())?.width ?? 0)).toBe(300)
        await card(page).getByRole('button', { name: 'Show the full card', exact: true }).click()
        await expect(card(page).getByRole('button', { name: 'Return to compact card', exact: true })).toBeFocused()
        await expect(card(page).locator('.ai-card__header').getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
        await expect(card(page).locator('.ai-card__primary-actions').getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        await expect(card(page).locator('.ai-card__primary-actions').getByRole('button', { name: 'Open in side panel', exact: true })).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Stop reading', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await expectQuickOriginal(card(page), 'The quick brown fox jumps over the lazy dog.')
        await expect(card(page).locator('.ai-card__text')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        expect(server.requests).toHaveLength(1)
        await clear(page)
        const release = server.holdNextStream()
        try {
            await openCard(page)
            await expect(card(page)).toHaveAttribute('data-layout', 'compact')
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            expect(server.requests).toHaveLength(1)
            await retryTranslation(card(page))
            await expect(card(page)).toHaveAttribute('data-status', 'streaming')
            await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
            const body = await card(page).locator('.ai-card__body').elementHandle()
            const layout = card(page).locator('.ai-card__layout')
            await layout.click()
            await expectQuickOriginal(card(page), 'The quick brown fox jumps over the lazy dog.')
            await card(page).locator('.ai-card__picker').click()
            await expect(card(page).getByRole('button', { name: 'Look up with page context' })).toBeDisabled()
            await page.keyboard.press('Escape')
            await layout.click()
            await expect(card(page)).toHaveAttribute('data-layout', 'compact')
            await expect(card(page)).toHaveAttribute('data-status', 'streaming')
            expect(await body.evaluate(node => node.isConnected)).toBe(true)
            await body.dispose()
            await card(page).getByRole('button', { name: 'Stop', exact: true }).click()
            await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
            await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
            expect(server.requests).toHaveLength(2)
        } finally { release() }

        // A text control always gets the standard card with its editing actions.
        await clear(page)
        await dragSelectInControl(page, '#ta', 4, 120)
        await expect(trigger(page)).toBeVisible()
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__picker')).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Write at cursor', exact: true })).toBeVisible()

        // A failure keeps its explanation and a way forward.
        await configureProvider({ apiKey: 'sk-429', quickCard: { layout: 'compact' } })
        await openCard(page)
        await expect(card(page).locator('.ai-card__error')).toContainText('Rate limited')
        const sent = server.requests.length
        await retryTranslation(card(page))
        await expect.poll(() => server.requests.length).toBe(sent + 1)
    })

    test('cuts an over-long selection with a notice and hands the cut text to the workspace', async ({ configureProvider, context, extensionId, openFixturePage, server, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('huge')
        await page.evaluate(() => { document.getSelection()?.selectAllChildren(document.getElementById('huge')!) })
        const tabId = await serviceWorker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id ?? -1, page.url())
        await serviceWorker.evaluate(async (tabId) => {
            const hook = (globalThis as unknown as { __limidE2E: { command: (command: string, tab: unknown) => Promise<void> } }).__limidE2E
            await hook.command('translate-selection', { id: tabId })
        }, tabId)
        await expect(card(page).getByRole('status').filter({ hasText: 'only the first 20,000 characters' })).toBeVisible()
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expect(card(page).locator('.ai-card__error')).toHaveCount(0)
        const body = server.requests[0]?.body as { messages: { content: string }[] }
        expect(body.messages.map((message) => message.content).join('\n')).toContain('Huge selection text.')

        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await keepPanelInTab(context)
        await card(page).getByRole('button', { name: 'Open in side panel', exact: true }).click()
        await expect(card(page)).toHaveCount(0)
        const text = panel.getByRole('textbox', { name: 'Original', exact: true })
        await expect(text).toHaveValue(/^Huge selection text\./)
        expect(Array.from(await text.inputValue())).toHaveLength(20_000)
    })

    test('renders the title bar controls in Chinese dark 320px and the compact card in English light', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'dark', language: 'zh-CN', quickCard: { startPinned: true } })
        const page = await openFixturePage('card')
        await resizeViewport(page, { width: 320, height: 640 })
        // At 320px the sample paragraph wraps; a drag through its middle would run along the gap between its lines.
        await openCard(page, 'h1')
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expect(card(page).getByRole('button', { name: '取消固定', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await expect(card(page).getByRole('button', { name: '移动卡片（方向键）', exact: true })).toBeVisible()
        await expect(card(page).getByRole('button', { name: '关闭', exact: true }).first()).toBeVisible()
        const narrow = await card(page).boundingBox()
        expect(narrow?.x).toBeGreaterThanOrEqual(0)
        expect((narrow?.x ?? 0) + (narrow?.width ?? 0)).toBeLessThanOrEqual(320)
        await card(page).screenshot({ path: test.info().outputPath('card-zh-dark-320.png') })

        await card(page).getByRole('button', { name: '关闭', exact: true }).first().click()
        await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en', quickCard: { layout: 'compact' } })
        // The refreshed page policy relabels the trigger; the card preferences arrive with it.
        await clear(page)
        await selectElementText(page, 'h1')
        await expect(trigger(page)).toHaveAttribute('aria-label', 'Translate selection')
        await openCard(page, 'h1')
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expect(card(page).getByRole('button', { name: 'Show the full card', exact: true })).toBeVisible()
        const compact = await card(page).boundingBox()
        expect((compact?.x ?? 0) + (compact?.width ?? 0)).toBeLessThanOrEqual(320)
        await card(page).screenshot({ path: test.info().outputPath('card-en-light-compact-320.png') })
    })
})

for (const locale of ['en', 'zh-CN'] as const) {
    for (const input of [false, true]) {
        test(`${locale} ${input ? 'input' : 'compact expansion'} keeps every control reachable in a short 125% card without requests or writes`, async ({ configureProvider, openFixturePage, serviceWorker, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: locale, theme: locale === 'en' ? 'light' : 'dark', fontSize: 'large', density: 'compact', quickCard: { layout: 'compact' } })
            const page = await openFixturePage('card'), common = commonMessages[locale], quick = quickMessages[locale]
            const original = 'A long original for reading and editing. '.repeat(32).trimEnd()
            await resizeViewport(page, { width: input ? 640 : 320, height: input ? 800 : 240 })
            if (input) {
                await page.bringToFront()
                await page.locator('#ta').evaluate(node => {
                    document.body.prepend(node)
                    node.style.width = '100%'
                    node.style.boxSizing = 'border-box'
                })
                await page.locator('#ta').fill(original)
                await page.locator('#ta').focus()
                await expect.poll(() => page.locator('#ta').evaluate(node => document.hasFocus() && document.visibilityState === 'visible' && document.activeElement === node)).toBe(true)
                await page.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) }) }))
                await page.keyboard.press('Control+Home')
                await page.keyboard.press('Control+A')
                await expect.poll(() => page.locator('#ta').evaluate(field => (field as HTMLTextAreaElement).value.slice((field as HTMLTextAreaElement).selectionStart, (field as HTMLTextAreaElement).selectionEnd))).toBe(original)
                await page.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) }) }))
            } else await selectElementText(page, 'h1')
            await trigger(page).click()
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            if (input) await resizeViewport(page, { width: 320, height: 240 })
            const result = await card(page).locator('.ai-card__text').textContent()
            const before = await readingSnapshot(serviceWorker)
            expect(server.requests).toHaveLength(1)
            if (!input) {
                await expect(card(page)).toHaveAttribute('data-layout', 'compact')
                await reachable(card(page).getByRole('button', { name: quick['card.expand'], exact: true }), page)
                await page.keyboard.press('Enter')
                await expect(card(page).getByRole('button', { name: quick['card.collapse'], exact: true })).toBeFocused()
            }
            await expect(card(page)).toHaveAttribute('data-layout', 'standard')
            const reading = await card(page).locator('.ai-card__result').evaluate(node => {
                const style = getComputedStyle(node)
                return { height: node.clientHeight, line: Number.parseFloat(style.lineHeight), padding: Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom), body: node.parentElement?.clientHeight }
            })
            expect(reading.height, JSON.stringify(reading)).toBeGreaterThanOrEqual(reading.line + reading.padding)
            const tools = card(page).locator('.ai-card__primary-actions')
            await expect(card(page).locator('.ai-card__header').getByRole('button', { name: quick['card.settings'], exact: true })).toBeVisible()
            await expect(tools.getByRole('button', { name: common['action.copy'], exact: true })).toBeVisible()
            await expect(tools.getByRole('button', { name: quick['card.openInSidePanel'], exact: true })).toBeVisible()
            if (input) await expect(tools.getByRole('button', { name: quick['card.replace'], exact: true })).toBeEnabled()
            const source = card(page).locator('.ai-card__lookup textarea')
            await expect(source).toHaveAttribute('readonly', '')
            await expect(source).toHaveValue(input ? original : 'Card fixture')
            await expect(card(page).getByRole('button', { name: quick['lookup.full'], exact: true })).toHaveCount(0)
            await expect(card(page).getByRole('button', { name: contextualLookupText(locale, 'listen'), exact: true })).toHaveCount(0)
            const action = card(page).locator('.ai-card__picker')
            await reachable(action, page)
            const controls = card(page).locator('button:not(:disabled), textarea')
            for (let index = 0; index < await controls.count(); index++) {
                const control = controls.nth(index)
                if (await control.isVisible()) await reachable(control, page)
            }
            if (!input) {
                await reachable(card(page).getByRole('button', { name: quick['card.collapse'] }), page)
                await page.keyboard.press('Enter')
                await expect(card(page).getByRole('button', { name: quick['card.expand'] })).toBeFocused()
                await expect(source).toHaveCount(0)
                await page.keyboard.press('Enter')
                await expect(source).toHaveValue('Card fixture')
            } else {
                await expect(source).toHaveValue(original)
                await expect(card(page).locator('.ai-card__layout')).toHaveCount(0)
            }
            await expect(card(page).locator('.ai-card__text')).toHaveText(result ?? '')
            await expect(card(page).getByRole('button', { name: common['action.close'], exact: true }).first()).toBeVisible()
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            expect(server.requests).toHaveLength(1)
            expect(await readingSnapshot(serviceWorker)).toEqual(before)
            await card(page).screenshot({ path: info.outputPath(`${locale}-${input ? 'input' : 'expanded'}-320x240.png`) })
        })
    }
}

test('standard card places Settings in the header and Open in side panel immediately left of Retry', async ({ configureProvider, context, extensionId, openFixturePage }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'zh-CN', quickCard: { startPinned: true } })
    for (const existing of context.pages()) {
        if (existing.url().startsWith(`chrome-extension://${extensionId}/options.html`)) await existing.close()
    }
    const page = await openFixturePage('card')
    await openCard(page)
    const quick = card(page)
    await expect(quick).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })

    const headerLabels = await quick.locator('.ai-card__header-actions button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
    expect(headerLabels).toEqual(['取消固定', '设置', '关闭'])

    const panelBtn = quick.locator('.ai-card__primary-actions').getByRole('button', { name: '在侧边栏中打开', exact: true })
    const retryBtn = quick.locator('.ai-card__primary-actions').getByRole('button', { name: '重新翻译', exact: true })
    await expect(panelBtn).toBeVisible()
    await expect(retryBtn).toBeVisible()
    const [panelBox, retryBox] = await Promise.all([panelBtn.boundingBox(), retryBtn.boundingBox()])
    expect(panelBox).not.toBeNull()
    expect(retryBox).not.toBeNull()
    expect(Math.abs(panelBox!.y - retryBox!.y)).toBeLessThanOrEqual(1)
    expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(retryBox!.x)

    await quick.locator('.ai-card__header-actions').getByRole('button', { name: '设置', exact: true }).click()
    await expect.poll(() => context.pages().some(tab => tab.url().startsWith(`chrome-extension://${extensionId}/options.html`))).toBe(true)
})
