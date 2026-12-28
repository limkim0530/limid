import { pageSelectChoices } from '../fixtures/page-controls'
import type { Page, Worker } from '@playwright/test'
import { test, expect, openResultOptions } from '../fixtures/extension'
import { commonMessages } from '../../src/i18n/messages/common'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { languageOptions } from '../../src/i18n/language-names'

const layouts = [
    { locale: 'zh-CN' as const, theme: 'light' as const, fontSize: 'default' as const, density: 'comfortable' as const, width: 375, height: 800 },
    { locale: 'zh-CN' as const, theme: 'light' as const, fontSize: 'default' as const, density: 'comfortable' as const, width: 320, height: 800 },
    { locale: 'en' as const, theme: 'dark' as const, fontSize: 'large' as const, density: 'compact' as const, width: 320, height: 480 },
]
interface Layout { locale: 'en' | 'zh-CN'; theme: 'light' | 'dark'; fontSize: 'default' | 'large'; density: 'comfortable' | 'compact'; width: number; height: number }
async function openPanel(page: Page, id: string, layout: Layout) {
    await page.setViewportSize({ width: layout.width, height: layout.height }); await page.goto(`chrome-extension://${id}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: sidepanelMessages[layout.locale]['field.text'], exact: true })).toBeEnabled()
}
async function storage(worker: Worker) { return worker.evaluate(async () => [await chrome.storage.local.get(null), await chrome.storage.session.get(null)]) }
async function containedLayer(page: Page, name: string) {
    const layer = page.getByRole('dialog', { name, exact: true }); await expect(layer).toBeVisible()
    const bounds = (await page.locator('.workspace-body').boundingBox())!, box = (await layer.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(bounds.y + 7); expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height - 7)
    await expect(layer).not.toHaveAttribute('aria-modal', 'true'); return layer
}
async function noOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    const footer = (await page.locator('.result-toolbar').boundingBox())!
    expect(footer.y + footer.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1)
}

for (const layout of layouts) {
    test(`Panel fixed tools and mutually exclusive layers ${layout.locale} ${layout.width}x${layout.height}`, async ({ configureProvider, context, extensionId, serviceWorker, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-session', language: layout.locale, theme: layout.theme, fontSize: layout.fontSize, density: layout.density })
        const page = await context.newPage(); await openPanel(page, extensionId, layout)
        const text = ('A complete original passage with a long result.\n').repeat(65) + '**FULL TAIL**'
        await page.getByRole('textbox', { name: sidepanelMessages[layout.locale]['field.text'], exact: true }).fill(text)
        await page.locator('.run-bar > .primary').click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).toContainText('FULL TAIL')
        await expect.poll(async () => JSON.stringify((await storage(serviceWorker))[1])).toContain('"result":"Result for: ')
        const before = await storage(serviceWorker), requests = server.requests.length, y = (await page.locator('.result-heading').boundingBox())!.y
        await page.locator('.task-options-trigger').click()
        const task = await containedLayer(page, sidepanelMessages[layout.locale]['task.options'])
        await expect(task.getByRole('button', { name: sidepanelMessages[layout.locale]['task.manageProviders'], exact: true })).toBeVisible()
        expect((await page.locator('.result-heading').boundingBox())!.y).toBe(y)
        await page.locator('.result-options-trigger').click(); await containedLayer(page, sidepanelMessages[layout.locale]['result.options']); await expect(task).toBeHidden()
        expect((await page.locator('.result-heading').boundingBox())!.y).toBe(y)
        const rendered = page.locator('.translation-result'); await rendered.evaluate(node => { node.dataset.sameRenderer = 'current' })
        await page.locator('.result-panel').evaluate(node => { node.scrollTop = node.scrollHeight })
        await expect(page.getByRole('dialog', { name: sidepanelMessages[layout.locale]['result.options'], exact: true })).toBeVisible(); await noOverflow(page)
        await page.getByRole('button', { name: sidepanelMessages[layout.locale]['result.close'], exact: true }).click()
        await page.locator('.result-actions').getByRole('button', { name: commonMessages[layout.locale]['action.copy'], exact: true }).click()
        await expect(page.locator('.result-actions button').first()).toHaveText(commonMessages[layout.locale]['action.copied'])
        await expect(rendered).toHaveAttribute('data-same-renderer', 'current')
        expect(server.requests).toHaveLength(requests); expect(await storage(serviceWorker)).toEqual(before)
        await page.screenshot({ path: testInfo.outputPath('fixed-tools.png') })
    })

    test(`Panel pointer, select menu, touch and keyboard focus ${layout.locale} ${layout.width}x${layout.height}`, async ({ configureProvider, context, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', language: layout.locale, theme: layout.theme, fontSize: layout.fontSize, density: layout.density })
        const page = await context.newPage(); await openPanel(page, extensionId, layout)
        const source = page.getByRole('textbox', { name: sidepanelMessages[layout.locale]['field.text'], exact: true }); await source.fill('The original stays intact through Escape.')
        const trigger = page.locator('.task-options-trigger'); await trigger.click(); await containedLayer(page, sidepanelMessages[layout.locale]['task.options'])
        expect(await trigger.evaluate(node => getComputedStyle(node).outlineWidth)).toBe('0px'); await expect(trigger).toBeFocused()
        await page.getByRole('button', { name: sidepanelMessages[layout.locale]['task.close'], exact: true }).click()
        await trigger.focus(); await trigger.press('Enter')
        const task = await containedLayer(page, sidepanelMessages[layout.locale]['task.options']), first = task.getByRole('combobox', { name: sidepanelMessages[layout.locale]['field.action'], exact: true })
        await expect(first).toBeFocused()
        expect(await first.evaluate(node => ({ outline: getComputedStyle(node).outlineWidth, offset: getComputedStyle(node).outlineOffset }))).toEqual({ outline: '2px', offset: '2px' })
        await first.press('ArrowDown')
        await expect(page.getByRole('listbox')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('listbox')).toBeHidden(); await expect(task).toBeVisible(); await expect(first).toBeFocused()
        await page.keyboard.press('Escape'); await expect(task).toBeHidden(); await expect(trigger).toBeFocused()
        await expect(source).toHaveValue('The original stays intact through Escape.')
        expect((await pageSelectChoices(page.getByRole('combobox', { name: sidepanelMessages[layout.locale]['field.from'], exact: true }))).map(option => option.value)).toEqual(['auto', ...languageOptions(layout.locale).map(([id]) => id)])
        expect((await pageSelectChoices(page.getByRole('combobox', { name: sidepanelMessages[layout.locale]['field.to'], exact: true }))).map(option => option.value)).toEqual(['auto', ...languageOptions(layout.locale).map(([id]) => id)])
        const cdp = await context.newCDPSession(page); await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
        // Inspecting the language menus can scroll the short source pane back to its top.
        await trigger.scrollIntoViewIfNeeded(); await expect(trigger).toBeInViewport()
        const box = (await trigger.boundingBox())!
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await containedLayer(page, sidepanelMessages[layout.locale]['task.options']); await expect(page.locator('main')).toHaveAttribute('data-input-modality', 'pointer')
        expect(await trigger.evaluate(node => getComputedStyle(node).outlineWidth)).toBe('0px')
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await cdp.detach()
        const outside = page.getByRole('button', { name: sidepanelMessages[layout.locale]['nav.workspaceLabel'], exact: true })
        await outside.click(); await expect(task).toBeHidden(); await expect(outside).toBeFocused()
        await source.click(); await expect(source).toBeFocused()
        await expect(page.locator('.result-actions button').first()).toBeDisabled(); expect(server.requests).toHaveLength(0); await noOverflow(page)
        await page.screenshot({ path: testInfo.outputPath('native-focus.png') })
    })
}

const english: Layout = { ...layouts[0]!, locale: 'en' }
test('Panel stream keeps Copy, disables Speech and stops the single original request', async ({ configureProvider, context, extensionId, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' }); const page = await context.newPage(); await openPanel(page, extensionId, english)
    const release = server.holdNextStream()
    await page.getByRole('textbox', { name: 'Original', exact: true }).fill('Stream remains owned by the original task.')
    await page.locator('.run-bar > .primary').click(); await expect(page.locator('.translation-result')).not.toBeEmpty()
    await expect(page.locator('.result-actions button').first()).toBeEnabled(); await expect(page.locator('.result-actions').getByRole('button', { name: 'Listen', exact: true })).toBeDisabled()
    await openResultOptions(page); await expect(page.getByRole('dialog', { name: 'Result options', exact: true })).toBeVisible(); expect(server.requests).toHaveLength(1)
    const fragment = await page.locator('.translation-result').textContent()
    await page.getByRole('button', { name: 'Stop', exact: true }).click(); release()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled'); await expect(page.locator('.translation-result')).toHaveText(fragment!); expect(server.requests).toHaveLength(1)
})
test('Panel partial failure retains the original for an explicit Retry', async ({ configureProvider, context, extensionId, server }) => {
    await configureProvider({ apiKey: 'sk-cut', language: 'en' }); const page = await context.newPage(); await openPanel(page, extensionId, english)
    await page.getByRole('textbox', { name: 'Original', exact: true }).fill('Keep the arrived partial response.')
    await page.locator('.run-bar > .primary').click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
    await expect(page.locator('.translation-result')).not.toBeEmpty(); await expect(page.locator('.result-actions button').first()).toBeEnabled()
    await page.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect.poll(() => server.requests.length).toBe(2); await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
    await expect(page.getByRole('textbox', { name: 'Original', exact: true })).toHaveValue('Keep the arrived partial response.')
})

test('339 a very wide Side Panel is filled edge to edge in every section', async ({ configureProvider, context, extensionId }, testInfo) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await context.newPage(); await page.setViewportSize({ width: 1200, height: 900 })
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await page.locator('#workbench-input').fill('wide panel')
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    const fills = async (...selectors: string[]) => {
        for (const selector of selectors) expect(await page.locator(selector).first().evaluate(node => {
            const box = node.getBoundingClientRect()
            return [Math.round(box.left), Math.round(document.documentElement.clientWidth - box.right)]
        }), selector).toEqual([0, 0])
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    }
    await fills('main', '.workspace-header', '.workspace-source', '.result-panel', '.result-toolbar')
    await page.screenshot({ path: testInfo.outputPath('wide-translate.png') })
    await page.getByRole('button', { name: 'Result options', exact: true }).click()
    const options = page.getByRole('dialog', { name: 'Result options', exact: true })
    await expect(options).toBeVisible()
    const trigger = (await page.getByRole('button', { name: 'Result options', exact: true }).boundingBox())!, layer = (await options.boundingBox())!
    expect(Math.abs(layer.x + layer.width - trigger.x - trigger.width)).toBeLessThanOrEqual(16)
    await page.screenshot({ path: testInfo.outputPath('wide-options.png') })
    await page.keyboard.press('Escape')
    for (const name of ['History', 'Vocabulary']) {
        await page.getByRole('button', { name, exact: true }).click()
        await fills('main', '.workspace-header', '.record-panel')
        await page.screenshot({ path: testInfo.outputPath(`wide-${name.toLowerCase()}.png`) })
    }
})

test('341 the language pickers are as wide as their choice and shorten only the longer one', async ({ configureProvider, context, extensionId }, testInfo) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await context.newPage(); await page.setViewportSize({ width: 1100, height: 800 })
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    const from = page.getByRole('combobox', { name: 'From', exact: true }), to = page.getByRole('combobox', { name: 'To', exact: true })
    await to.click(); await page.getByRole('option', { name: /^Automatic translation/ }).click()
    const measure = () => page.locator('.language-direction').evaluate(row => {
        const bounds = row.getBoundingClientRect()
        return {
            left: bounds.left,
            right: bounds.right,
            pickers: [...row.querySelectorAll('button')].map(button => {
                const box = button.getBoundingClientRect(), value = button.querySelector('.page-select-value')!, arrow = button.querySelector('.page-select-arrow')!.getBoundingClientRect()
                return { left: box.left, right: box.right, cut: value.scrollWidth > value.clientWidth, space: arrow.left - value.getBoundingClientRect().right }
            }),
        }
    })
    for (const width of [1100, 570]) {
        await page.setViewportSize({ width, height: 800 })
        const { left, right, pickers: [source, target] } = await measure()
        expect([source!.cut, target!.cut]).toEqual([false, false])
        for (const picker of [source!, target!]) expect(picker.space).toBeLessThanOrEqual(10)
        expect(target!.left - source!.right).toBeLessThanOrEqual(28)
        expect(Math.abs((source!.left - left) - (right - target!.right))).toBeLessThanOrEqual(1)
        await page.screenshot({ path: testInfo.outputPath(`languages-${width}.png`) })
    }
    await page.setViewportSize({ width: 320, height: 640 })
    const narrow = await measure()
    expect(narrow.pickers.map(picker => picker.cut)).toEqual([false, true])
    expect(narrow.pickers[0]!.left).toBeGreaterThanOrEqual(narrow.left - .5)
    expect(narrow.pickers[1]!.right).toBeLessThanOrEqual(narrow.right + .5)
    await page.screenshot({ path: testInfo.outputPath('languages-320.png') })

    // A short picker still opens a menu that shows whole names on one line.
    await page.setViewportSize({ width: 570, height: 800 })
    await from.click()
    const menu = page.getByRole('listbox')
    await expect(menu).toBeVisible()
    const rows = await menu.locator('.page-select-item').evaluateAll(items => items.map(item => item.getBoundingClientRect().height))
    expect(Math.max(...rows)).toBeLessThan(40)
    await page.screenshot({ path: testInfo.outputPath('languages-menu.png') })
    await page.keyboard.press('Escape')
    await to.click(); await expect(menu).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('languages-menu-to.png') })
})
