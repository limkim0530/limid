import type { BrowserContext, Locator, Page, Worker } from '@playwright/test'
import type { Locale, Settings, TranslationStartMessageV1 } from '@limid/contracts'
import { card, expect } from './extension'
import { chooseQuickSource } from './navigation'
import { timerClock } from './timer-clock'
import type { FixtureServer } from './fixture-server'

export interface ResultSurface {
    page: Page; root: Locator; body: Locator; manual: Locator; status: Locator; back: Locator; forward: Locator
    surface: 'quick' | 'panel'; locale: Locale; options: Page; clock: Awaited<ReturnType<typeof timerClock>>
    starts(): Promise<TranslationStartMessageV1['payload'][]>
}

export async function observeResultStarts(worker: Worker) {
    await worker.evaluate(() => {
        const starts: unknown[] = []
        Object.assign(globalThis, { __limidE2EStarts: starts })
        chrome.runtime.onConnect.addListener(port => {
            if (port.name !== 'translation.v1') return
            port.onMessage.addListener((message: { type?: string; payload?: unknown }) => {
                // Hover previews use the same port; ordinary task acceptance and preview HTTP are counted separately.
                if (message.type === 'translation.start' && (message.payload as { wordLookup?: string } | undefined)?.wordLookup !== 'preview') starts.push(structuredClone(message.payload))
            })
        })
    })
    return () => worker.evaluate(() => (globalThis as typeof globalThis & { __limidE2EStarts: TranslationStartMessageV1['payload'][] }).__limidE2EStarts)
}

export async function resultSurface(surface: 'quick' | 'panel', context: BrowserContext, extensionId: string, server: FixtureServer,
    starts: ResultSurface['starts'], options: { automatic?: boolean; markdown?: boolean; hover?: boolean; source?: string; locale?: Locale; autoTargets?: Settings['translation']['autoTargets'] } = {}): Promise<ResultSurface> {
    const settingsPage = context.pages().find(page => page.url().endsWith('/options.html'))!
    await settingsPage.evaluate(async change => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1,
            translation: { ...settings.translation, autoTargets: change.autoTargets ?? settings.translation.autoTargets },
            rendering: { ...settings.rendering, lookupAutomatically: change.automatic ?? false, markdown: change.markdown ?? true, wordHover: change.hover ?? false } } })
    }, options)
    const page = await context.newPage(), source = options.source ?? 'Markdown source', locale = options.locale ?? 'en'
    await page.setViewportSize({ width: 1024, height: 900 })
    if (surface === 'panel') {
        await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await page.locator('#workbench-input').fill(source)
        await page.keyboard.press('Control+Enter')
    } else {
        await page.goto(server.pageUrl('quick-contextual'))
        await page.locator('#source').evaluate((element, value) => { element.textContent = value }, source)
        await chooseQuickSource(page, '#source')
    }
    const root = surface === 'panel' ? page.locator('main') : card(page)
    await expect(root).toHaveAttribute('data-status', 'completed')
    if (source === 'serendipity') await expect(root.locator('.dictionary-result')).toHaveAttribute('data-dictionary-complete', 'true')
    else if (options.markdown !== false) await expect(root.locator('.ai-markdown')).toHaveCount(1)
    else await expect(root.locator('.plain')).toHaveCount(1)
    await expect(root.locator('.result-selection')).toHaveCount(1)
    const navigation = surface === 'panel' ? page.locator('.workbench-navigation') : root
    return { page, root, surface, locale, options: settingsPage, starts, body: root.locator(surface === 'panel' ? '.translation-result' : '.ai-card__result'),
        manual: root.getByRole('button', { name: locale === 'en' ? 'Translate selection' : '翻译选中内容', exact: true }),
        status: root.locator('.result-selection [role="status"]'),
        back: navigation.getByRole('button', { name: locale === 'en' ? 'Back' : '后退', exact: true }),
        forward: navigation.getByRole('button', { name: locale === 'en' ? 'Forward' : '前进', exact: true }),
        clock: await timerClock(page, extensionId, { delays: [500, 300] }) }
}

export const firstResultParagraph = (ui: ResultSurface): Locator => ui.body.locator('.ai-markdown > p, .plain, .dictionary-examples > div > p').first()
export async function selectResultParagraph(ui: ResultSurface, paragraph = firstResultParagraph(ui)): Promise<string> {
    await ui.page.bringToFront(); await paragraph.scrollIntoViewIfNeeded()
    const whole = await paragraph.evaluate(element => element.matches('.plain') || element.parentElement?.children.length === 1)
    if (whole) return dragResultText(ui, paragraph, 0, (await paragraph.textContent())!.length)
    await paragraph.click({ clickCount: 3, position: { x: 6, y: 8 } })
    await expect(ui.manual).toBeVisible()
    return nativeResultText(ui)
}
export function nativeResultText(ui: Pick<ResultSurface, 'body'>, trim = true): Promise<string> {
    return ui.body.evaluate((element, trim) => {
        const tree = element.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null }
        const text = (tree.getSelection?.() ?? document.getSelection())?.toString() ?? ''
        return trim ? text.trim() : text
    }, trim)
}

/** Ranges measure caret geometry only. The browser creates the selection through actual mouse input. */
export async function dragResultText(ui: Pick<ResultSurface, 'page' | 'body' | 'manual'>, element: Locator, start: number, end: number, backwards = false): Promise<string> {
    await ui.page.bringToFront(); await element.scrollIntoViewIfNeeded()
    const points = await element.evaluate((element, positions) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes: Text[] = []
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('button')) nodes.push(node as Text)
        return positions.map(position => {
            let remaining = position
            for (const node of nodes) {
                if (remaining <= node.length) {
                    const last = remaining === node.length, offset = last ? remaining - 1 : remaining
                    const range = document.createRange(); range.setStart(node, offset); range.setEnd(node, offset + 1)
                    const rect = range.getBoundingClientRect()
                    return { x: last ? rect.right - 0.1 : rect.left + 0.1, y: rect.top + rect.height / 2 }
                }
                remaining -= node.length
            }
            throw new Error('The selected result endpoint is outside the visible text')
        })
    }, [start, end])
    const from = points[backwards ? 1 : 0]!, to = points[backwards ? 0 : 1]!
    await ui.page.mouse.move(from.x, from.y); await ui.page.mouse.down(); await ui.page.mouse.move(to.x, to.y, { steps: 12 }); await ui.page.mouse.up()
    await expect(ui.manual).toBeVisible(); return nativeResultText(ui)
}

export async function assertResultStart(ui: ResultSurface, text: string, count = 2): Promise<void> {
    await expect.poll(async () => (await ui.starts()).length).toBe(count)
    const payload = (await ui.starts()).at(-1)!
    expect(payload).toMatchObject({ text, actionId: 'translate', sourceLanguage: 'auto', targetLanguage: 'auto', providerId: 'e2e', modelId: 'gpt-4o-mini', autoTargets: { first: 'zh-Hans', second: 'en' } })
    for (const key of ['wordLookup', 'contextualLookup', 'lookupSourceLanguage', 'settingsRevision', 'forceRefresh']) expect(payload).not.toHaveProperty(key)
}
