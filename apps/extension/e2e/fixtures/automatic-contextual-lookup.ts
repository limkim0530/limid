import type { BrowserContext, Locator, Page } from '@playwright/test'
import type { Locale, Settings } from '@limid/contracts'
import { quickMessages } from '../../src/i18n/messages/quick'
import { card, expect } from './extension'
import { chooseQuickSource } from './navigation'
import { QUICK_CONTEXT_SOURCE } from './quick-contextual-page'
import type { FixtureServer } from './fixture-server'

export type LookupSurface = 'panel' | 'quick'
export const AUTO_SOURCE = QUICK_CONTEXT_SOURCE
export interface AutomaticSurface {
    page: Page; field: Locator; root: Locator; automatic: ReturnType<typeof lookupPreferences>; manual: Locator; identity: Locator; back: Locator; forward: Locator; surface: LookupSurface; locale: Locale
}

export function lookupPreferences(context: BrowserContext) {
    const options = context.pages().find(page => page.url().endsWith('/options.html'))!
    const update = (preferences: Partial<Pick<Settings['rendering'], 'lookupAutomatically' | 'readLookupAloud'>>, apiKey?: string) => options.evaluate(async ({ preferences, apiKey }) => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        if (apiKey !== undefined) settings.providers[0]!.apiKey = apiKey
        await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1, rendering: { ...settings.rendering, ...preferences } } })
    }, { preferences, apiKey })
    return { update, check: (apiKey?: string) => update({ lookupAutomatically: true }, apiKey), uncheck: () => update({ lookupAutomatically: false }),
        isChecked: () => options.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).rendering.lookupAutomatically) }
}
/** An open panel asks the Worker again after each change; a selection made before that answer still follows the old settings. */
async function panelReadsAgain(page: Page, change: () => Promise<void>): Promise<void> {
    const read = await page.evaluateHandle(() => {
        const native = chrome.runtime.sendMessage
        return { applied: new Promise<void>(resolve => {
            chrome.runtime.sendMessage = (async (...args: unknown[]): Promise<unknown> => {
                const reply: unknown = await Reflect.apply(native, chrome.runtime, args)
                if ((args[0] as { type?: string } | null)?.type === 'workbench.settings.get') {
                    chrome.runtime.sendMessage = native
                    requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) })
                }
                return reply
            })
        }) }
    })
    await change()
    await read.evaluate(({ applied }) => applied)
    await read.dispose()
}
export async function automaticSurface(surface: LookupSurface, context: BrowserContext, extensionId: string, server: FixtureServer, locale: Locale = 'en', text = AUTO_SOURCE, beforeTask?: (page: Page) => Promise<void>): Promise<AutomaticSurface> {
    const page = await context.newPage()
    await page.setViewportSize({ width: locale === 'en' ? 800 : surface === 'panel' ? 360 : 320, height: 900 })
    if (surface === 'panel') { await page.goto(`chrome-extension://${extensionId}/sidepanel.html`); await beforeTask?.(page); await page.locator('#workbench-input').fill(text) }
    else {
        await page.goto(server.pageUrl('quick-contextual'))
        await beforeTask?.(page)
        if (text !== AUTO_SOURCE) await page.locator('#source').evaluate((element, text) => { element.textContent = text }, text)
        await chooseQuickSource(page, '#source')
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
    }
    const root = surface === 'panel' ? page.locator('main') : card(page)
    const preferences = lookupPreferences(context)
    const navigation = surface === 'panel' ? page.locator('.workbench-navigation') : root
    return { page, root, surface, locale, field: surface === 'panel' ? page.locator('#workbench-input') : root.locator('.ai-card__lookup textarea'),
        automatic: { ...preferences, check: async apiKey => {
            if (surface === 'panel') { await panelReadsAgain(page, () => preferences.check(apiKey)); return }
            await preferences.check(apiKey)
            await expect(root.getByText(quickMessages[locale]['card.settingsChanged'], { exact: true })).toBeVisible()
        } },
        manual: root.locator('.lookup-submit'),
        identity: surface === 'panel' ? page.locator('.lookup-current') : root.locator('.ai-card__lookup-identity'),
        back: surface === 'panel' ? navigation.locator('button').nth(0) : navigation.getByRole('button', { name: locale === 'en' ? 'Back' : '后退', exact: true }),
        forward: surface === 'panel' ? navigation.locator('button').nth(1) : navigation.getByRole('button', { name: locale === 'en' ? 'Forward' : '前进', exact: true }),
    }
}
/** Positions are ASCII here; every selection is made with actual trusted keyboard input. */
export async function selectAutomaticOriginal(ui: AutomaticSurface, start = 4, end = 8): Promise<void> {
    await ui.page.bringToFront(); await ui.field.scrollIntoViewIfNeeded(); await ui.field.focus()
    const length = await ui.field.evaluate(element => (element as HTMLTextAreaElement).value.length)
    if (length - start < start) {
        await ui.page.keyboard.press('Control+End')
        for (let index = length; index > start; index--) await ui.page.keyboard.press('ArrowLeft')
    } else {
        await ui.page.keyboard.press('Control+Home')
        for (let index = 0; index < start; index++) await ui.page.keyboard.press('ArrowRight')
    }
    if (1 + (length - end) < end - start) {
        await ui.page.keyboard.press('Control+Shift+End')
        for (let index = length; index > end; index--) await ui.page.keyboard.press('Shift+ArrowLeft')
    } else {
        for (let index = start; index < end; index++) await ui.page.keyboard.press('Shift+ArrowRight')
    }
    await expect(ui.field).toHaveJSProperty('selectionStart', start)
    await expect(ui.field).toHaveJSProperty('selectionEnd', end)
}
export async function mouseAutomaticWord(ui: AutomaticSurface): Promise<void> {
    await ui.page.bringToFront(); await ui.field.scrollIntoViewIfNeeded()
    const point = await ui.field.evaluate(element => {
        const box = element.getBoundingClientRect(), style = getComputedStyle(element), canvas = document.createElement('canvas'), context = canvas.getContext('2d')!
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        return { x: box.x + Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.borderLeftWidth) + context.measureText('The bank').width - context.measureText('bank').width / 2,
            y: box.y + Number.parseFloat(style.paddingTop) + Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.lineHeight) / 2 }
    })
    await ui.page.mouse.click(point.x, point.y, { clickCount: 2 })
}
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
export function assertAutomaticRequest(server: FixtureServer, text = AUTO_SOURCE, start = 4, end = 8): void {
    const payloads = strings(server.requests.at(-1)?.body).filter(value => value.startsWith('{"contextBefore":'))
    expect(payloads).toHaveLength(1)
    expect(JSON.parse(payloads[0]!)).toEqual({ contextBefore: text.slice(0, start), selectedWord: text.slice(start, end), contextAfter: text.slice(end), selectionStart: start, selectionEnd: end })
}
export async function settleAutomatic(ui: AutomaticSurface, server: FixtureServer, count: number, term = 'bank'): Promise<void> {
    await expect.poll(() => server.requests.length).toBe(count)
    await expect(ui.identity).toContainText(term)
    await expect(ui.root).toHaveAttribute('data-status', 'completed')
}
