import type { BrowserContext, Frame, Page } from '@playwright/test'
import type { Settings } from '@limid/contracts'
import { expect } from './extension'
import type { FixtureServer } from './fixture-server'
import type { SelectionDiagnosticMarker } from './frame-selection-diagnostics-types'

export const pageContextCard = (scope: Page | Frame) => scope.locator('limid-quick-ui .ai-card')
export const pageContextView = (scope: Page | Frame) => pageContextCard(scope).getByRole('button', { name: /^(Look up with page context|网页语境查词)$/ })
export const pageContextSend = (scope: Page | Frame) => pageContextCard(scope).getByRole('button', { name: /^(Send context lookup|发送语境并查词)$/ })
export const pageContextCancel = (scope: Page | Frame) => pageContextCard(scope).getByRole('button', { name: /^(Return to task|返回原任务)$/ })
export const pageContextText = (scope: Page | Frame) => pageContextCard(scope).locator('.ai-card__page-text')
export const pageContextStatus = (scope: Page | Frame) => pageContextCard(scope).locator('.ai-card__page-context > [role=status]')

export async function waitPageContextCompleted(scope: Page | Frame): Promise<void> {
    const card = pageContextCard(scope)
    await expect(card).toHaveAttribute('data-status', 'completed')
    const math = card.locator('.ai-card__result .ai-math').first()
    if (await math.count()) await expect(math).toHaveAttribute('data-enhanced', 'math')
}

export async function selectPageContextWord(scope: Page | Frame, selector: string, term = 'bank', marker?: SelectionDiagnosticMarker): Promise<void> {
    marker?.mark('scroll-start')
    const target = scope.locator(selector)
    if ('parentFrame' in scope) {
        const owners: Awaited<ReturnType<Frame['frameElement']>>[] = []
        let current: Frame = scope
        while (current.parentFrame()) {
            const parent = current.parentFrame()
            if (!parent) break
            owners.unshift(await current.frameElement()); current = parent
        }
        try {
            // Complete ancestor scrolling before selecting, as in the existing native frame helper.
            for (const owner of owners) {
                await owner.scrollIntoViewIfNeeded()
                await scope.page().evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
            }
        } finally { for (const owner of owners) await owner.dispose() }
    }
    await target.scrollIntoViewIfNeeded()
    await scope.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    marker?.mark('scroll-complete')
    const point = await target.evaluate((element, term) => {
        const node = element.firstChild
        if (!(node instanceof Text)) throw new Error('The native word target must start with text')
        const start = node.data.indexOf(term), range = document.createRange()
        if (start < 0) throw new Error('The native word target has no requested term')
        range.setStart(node, start); range.setEnd(node, start + term.length)
        const box = range.getBoundingClientRect(), parent = element.getBoundingClientRect()
        return { x: box.x - parent.x + box.width / 2, y: box.y - parent.y + box.height / 2 }
    }, term)
    marker?.mark('pointer-start')
    await target.click({ position: point, clickCount: 2 })
    marker?.mark('pointer-complete')
    await expect.poll(() => scope.evaluate(() => document.getSelection()?.toString().trim())).toBe(term)
    marker?.mark('selection-confirmed')
    await activatePageContext(scope, marker)
}

export async function activatePageContext(scope: Page | Frame, marker?: SelectionDiagnosticMarker): Promise<void> {
    const card = pageContextCard(scope), previous = await card.locator('.ai-card__body').count() ? await card.locator('.ai-card__body').elementHandle() : null
    try {
        marker?.mark('trigger-click-start')
        await scope.locator('limid-trigger .ai-trigger').click()
        if (previous) await expect.poll(() => previous.evaluate(element => element.isConnected)).toBe(false)
        await waitPageContextCompleted(scope)
        marker?.mark('card-visible')
    } finally { await previous?.dispose() }
}

/** Only real keyboard selection; no Selection API writes or synthetic pointer events. */
export async function selectPageContextControl(page: Page, selector: string, start: number, end: number): Promise<void> {
    const field = page.locator(selector)
    await page.bringToFront(); await field.scrollIntoViewIfNeeded(); await field.focus(); await page.keyboard.press('Control+Home')
    for (let index = 0; index < start; index++) await page.keyboard.press('ArrowRight')
    for (let index = start; index < end; index++) await page.keyboard.press('Shift+ArrowRight')
    expect(await field.evaluate(element => ({ start: (element as HTMLTextAreaElement).selectionStart, end: (element as HTMLTextAreaElement).selectionEnd }))).toEqual({ start, end })
    await activatePageContext(page)
}

export async function selectReadonlyPageContextControl(page: Page, selector: string): Promise<void> {
    const field = page.locator(selector)
    await field.scrollIntoViewIfNeeded()
    const point = await field.evaluate(element => {
        const field = element as HTMLTextAreaElement, style = getComputedStyle(field)
        const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
        ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        return { x: Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft) + ctx.measureText('Before ').width + ctx.measureText('bank').width / 2,
            y: Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.paddingTop) + (Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2) / 2 }
    })
    await field.click({ position: point, clickCount: 2 })
    expect(await field.evaluate(element => { const f = element as HTMLTextAreaElement; return f.value.slice(f.selectionStart, f.selectionEnd).trim() })).toBe('bank')
    await activatePageContext(page)
}

/** Current E2E setup only: ordinary word results must permit the existing writeback operation. */
export async function ordinaryControlSettings(context: BrowserContext, extensionId: string): Promise<void> {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/options.html`)
    await page.evaluate(async () => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        settings.vocabulary.dictionaryMode = false; settings.revision += 1
        await chrome.storage.local.set({ settings })
    })
    await page.close()
}

export async function changePageContextSettings(context: BrowserContext, extensionId: string,
    change: { apiKey?: string; paused?: boolean; inputControls?: boolean; autoCollect?: boolean; targetLanguage?: string }): Promise<void> {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/options.html`)
    await page.evaluate(async change => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        if (change.apiKey !== undefined) settings.providers[0]!.apiKey = change.apiKey
        if (change.paused !== undefined) settings.sites.paused = change.paused
        if (change.inputControls !== undefined) settings.selection.inputControls = change.inputControls
        if (change.autoCollect !== undefined) settings.vocabulary.autoCollect = change.autoCollect
        if (change.targetLanguage !== undefined) settings.translation.targetLanguage = change.targetLanguage
        settings.revision += 1; await chrome.storage.local.set({ settings })
    }, change)
    await page.close()
}

export async function openPageContextGroup(scope: Page | Frame): Promise<void> {
    const card = pageContextCard(scope), expand = card.getByRole('button', { name: /^(Show the full card|展开完整卡片)$/ })
    if (await expand.count()) await expand.click()
    const picker = card.locator('.ai-card__picker')
    if (await picker.getAttribute('aria-expanded') === 'false') await picker.click()
    await expect(pageContextView(scope)).toBeVisible()
}

export async function sendPageContext(scope: Page | Frame): Promise<void> {
    const body = await pageContextCard(scope).locator('.ai-card__body').elementHandle()
    try {
        await pageContextSend(scope).click()
        await expect.poll(() => body.evaluate(element => element.isConnected)).toBe(false)
        await waitPageContextCompleted(scope)
    } finally { await body.dispose() }
}

const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
export function pageContextPayload(server: FixtureServer): { contextBefore: string; selectedWord: string; contextAfter: string; selectionStart: number; selectionEnd: number } {
    const json = strings(server.requests.at(-1)?.body).filter(text => text.startsWith('{"contextBefore":'))
    expect(json).toHaveLength(1)
    return JSON.parse(json[0]!) as ReturnType<typeof pageContextPayload>
}
