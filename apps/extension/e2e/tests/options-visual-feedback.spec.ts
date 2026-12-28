import type { HistoryItemV1, VocabularyItemV1 } from '@limid/contracts'
import type { Locator, Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { expect, test } from '../fixtures/extension'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { showRecordDetails } from '../fixtures/panel-records'
import { importVocabulary } from '../fixtures/vocabulary-consistency'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { vocabularyKey } from '../../src/test-utils/vocabulary-key'

const variants = [
    { name: 'wide English light', locale: 'en', theme: 'light', width: 1280, fontSize: 'default', density: 'comfortable', fractional: false },
    { name: 'narrow Chinese dark 125%', locale: 'zh-CN', theme: 'dark', width: 360, fontSize: 'large', density: 'compact', fractional: false },
    { name: 'fractional English light', locale: 'en', theme: 'light', width: 321, fontSize: 'large', density: 'comfortable', fractional: true },
] as const

async function pageWidth(page: Page, selector: string, fractional: boolean) {
    if (fractional) await page.locator(selector).evaluate(node => { (node as HTMLElement).style.width = 'calc(100% - .5px)' })
}

for (const variant of variants) {
    test('Settings destinations share their edges and switches stay reachable: ' + variant.name, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, density: variant.density })
        const page = await context.newPage()
        await page.setViewportSize({ width: variant.width, height: 760 })
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await pageWidth(page, '.settings-shell', variant.fractional)
        const content = page.locator('.settings-content')
        const original = await content.boundingBox()
        expect(original).not.toBeNull()
        const edges = []
        for (const destination of ['appearance', 'providers', 'actions', 'translation', 'selection', 'ocr', 'speech', 'learning', 'sites', 'data', 'shortcuts', 'privacy', 'reset'] as const) {
            await chooseSettingsDestination(page, destination)
            const box = await content.boundingBox()
            if (!box || !original) throw new Error('Expected the visible settings content')
            expect(Math.abs(box.x - original.x)).toBeLessThanOrEqual(.5)
            expect(Math.abs(box.x + box.width - original.x - original.width)).toBeLessThanOrEqual(.5)
            expect(await page.locator('.settings-content-scroll').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
            edges.push({ destination, left: box.x, right: box.x + box.width })
        }
        if (variant.fractional) expect(original!.width % 1).not.toBe(0)
        const titles = page.locator('.settings-nav-group-title')
        await expect(titles).toHaveCount(2)
        if (variant.width > 760) {
            const groups = await titles.evaluateAll(nodes => nodes.map(node => {
                const item = node.parentElement!.querySelector('button > span')!, style = getComputedStyle(node)
                return { tag: node.tagName, tabIndex: node.getAttribute('tabindex'), weight: style.fontWeight, left: node.getBoundingClientRect().left, childLeft: item.getBoundingClientRect().left }
            }))
            for (const group of groups) { expect(group.tag).toBe('P'); expect(group.tabIndex).toBeNull(); expect(group.weight).toBe('600'); expect(group.left).toBeLessThan(group.childLeft) }
            await expect(page.locator('.settings-nav-group button[aria-current="page"]')).toHaveCount(1)
            await info.attach('navigation-group-hierarchy', { body: JSON.stringify(groups), contentType: 'application/json' })
        }
        await chooseSettingsDestination(page, 'translation')
        const control = page.locator('.ui-switch:has(#settings-markdown)')
        const checkbox = control.locator('input')
        const track = control.locator('span')
        const box = await track.boundingBox()
        if (!box) throw new Error('Expected the switch track')
        expect(box.width / box.height).toBeGreaterThanOrEqual(1.75)
        await expect(checkbox).toBeChecked()
        await control.click()
        await expect(checkbox).not.toBeChecked()
        const unsaved = page.locator('.save-state')
        await expect(unsaved).toHaveAttribute('data-state', 'unsaved')
        await expect(unsaved).toHaveCSS('font-weight', '600')
        const status = await unsaved.evaluate(node => ({ color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor }))
        expect(status.background).not.toBe('rgba(0, 0, 0, 0)')
        await expect(unsaved).toBeInViewport()
        await page.screenshot({ path: info.outputPath('unsaved-settings.png') })
        await checkbox.focus()
        await page.keyboard.press('Space')
        await expect(checkbox).toBeChecked()
        // Switched back to the stored value: nothing is left to save.
        await expect(unsaved).toHaveAttribute('data-state', 'saved')
        await expect(page.locator('.save-area > button')).toBeDisabled()
        await expect(track).toHaveCSS('outline-width', '2px')
        await expect(control).toBeInViewport()
        await page.keyboard.press('Space')
        await expect(checkbox).not.toBeChecked()
        await expect(unsaved).toHaveAttribute('data-state', 'unsaved')
        await page.locator('.save-area > button').click()
        await expect(unsaved).toHaveAttribute('data-state', 'saved')
        await info.attach('destination-edges', { body: JSON.stringify(edges), contentType: 'application/json' })
        await page.screenshot({ path: info.outputPath('settings-switches.png') })
        expect(server.requests).toHaveLength(0)
    })

    test('both record details follow their title and keep every action reachable: ' + variant.name, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, density: variant.density })
        const options = await context.newPage()
        await options.goto('chrome-extension://' + extensionId + '/options.html')
        const time = Date.UTC(2026, 11, 9, 12)
        const original = 'Saved original passage with a long explanation. '.repeat(6)
        const history: HistoryItemV1 = { schemaVersion: 1, id: 'test-history', dedupeKey: createHash('sha256').update(original).digest('hex'), createdAt: time, updatedAt: time, text: original, result: '已保存的译文，包含可阅读的完整内容。'.repeat(12), actionId: 'translate', actionName: 'Translate', providerId: 'e2e', providerName: 'E2E provider', modelId: 'gpt-4o-mini', sourceLanguage: 'en', targetLanguage: 'zh-Hans', surface: 'workbench', outputRenderingFormat: 'inherit', favorite: false }
        const word: VocabularyItemV1 = { schemaVersion: 1, id: 'test-word', dedupeKey: vocabularyKey('serendipity', 'en'), term: 'serendipity', description: '机缘巧合。A long saved explanation remains readable in this narrow view. '.repeat(8), sourceLanguage: 'en', targetLanguage: 'zh-Hans', createdAt: time, updatedAt: time, reviewCount: 0 }
        const imported: { type: string } = await options.evaluate(item => chrome.runtime.sendMessage({ version: 1, type: 'history.import', payload: { items: [item] } }), history)
        expect(imported.type).toBe('history.imported')
        expect((await importVocabulary(options, [word])).type).toBe('vocabulary.imported')
        const page = await context.newPage()
        await page.setViewportSize({ width: variant.width === 1280 ? 480 : variant.width, height: 640 })
        await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        await pageWidth(page, '.workbench', variant.fractional)
        const copy = sidepanelMessages[variant.locale]
        for (const record of [{ tab: copy['history.label'], selector: '.history-item' }, { tab: copy['vocabulary.label'], selector: '.vocabulary-item' }]) {
            await page.getByRole('button', { name: record.tab, exact: true }).click()
            const row = page.locator(record.selector)
            await expect(row).toHaveCount(1)
            const detail = await showRecordDetails(row)
            await expect(detail).toBeVisible()
            const data = await recordGeometry(row)
            for (const left of data.detailStarts) expect(Math.abs(left - data.titleLeft)).toBeLessThanOrEqual(.5)
            expect(data.titleLeft - data.rowLeft).toBeGreaterThan(0)
            expect(data.rowRight).toBeLessThanOrEqual(data.scrollRight)
            expect(data.horizontalOverflow).toBeLessThanOrEqual(0)
            for (const action of await detail.locator('.record-actions button').all()) {
                await action.scrollIntoViewIfNeeded()
                await action.focus()
                await expect(action).toBeFocused()
                await expect(action).toBeInViewport()
            }
            await info.attach(record.selector + '-geometry', { body: JSON.stringify(data), contentType: 'application/json' })
            await page.screenshot({ path: info.outputPath(record.selector.slice(1) + '.png') })
        }
        expect(server.requests).toHaveLength(0)
    })
}

async function recordGeometry(row: Locator) {
    return row.evaluate(node => {
        const title = node.querySelector('.record-preview'), scroll = node.closest('.record-scroll')
        if (!title || !scroll) throw new Error('Expected the record title and scroll region')
        const starts = [...node.querySelectorAll('.record-meta, .record-content, .record-actions')]
        if (starts.length < 3) throw new Error('Expected record metadata, text and actions')
        return { titleLeft: title.getBoundingClientRect().left, rowLeft: node.getBoundingClientRect().left, rowRight: node.getBoundingClientRect().right, scrollRight: scroll.getBoundingClientRect().right, detailStarts: starts.map(item => item.getBoundingClientRect().left), horizontalOverflow: scroll.scrollWidth - scroll.clientWidth }
    })
}
