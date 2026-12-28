import type { Settings } from '@limid/contracts'
import type { Locator, Page } from '@playwright/test'
import { optionsMessages } from '../../src/i18n/messages/options'
import { expect, test } from '../fixtures/extension'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { choosePageSelect } from '../fixtures/page-controls'

/** Item 345: a Save that cannot go through shows what is missing, where it is missing. */
const saved = (page: Page) => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
const card = (page: Page) => page.locator('.settings-problem')

/** The field is in view: inside the scrolling pane and not under the card that stays at its top. */
async function expectClear(page: Page, field: Locator): Promise<void> {
    await expect(field).toBeFocused()
    await expect.poll(async () => {
        const [pane, top, box] = await Promise.all([page.locator('.settings-content-scroll').boundingBox(), card(page).boundingBox(), field.boundingBox()])
        if (!pane || !top || !box) return 'missing'
        if (top.y < pane.y || top.y + top.height > pane.y + pane.height) return 'card out of view'
        if (box.y < top.y + top.height) return 'under the card'
        return box.y + Math.min(box.height, 60) <= pane.y + pane.height ? 'clear' : 'below the pane'
    }).toBe('clear')
}

for (const scenario of [
    { label: 'wide English light', width: 1280, height: 720, language: 'en', theme: 'light', fontSize: 'default' },
    { label: 'narrow English dark', width: 360, height: 640, language: 'en', theme: 'dark', fontSize: 'default' },
    { label: 'narrow Chinese large text', width: 360, height: 640, language: 'zh-CN', theme: 'light', fontSize: 'large' },
    { label: 'wide Chinese dark', width: 1280, height: 720, language: 'zh-CN', theme: 'dark', fontSize: 'default' },
] as const) test('a blank model ID is shown in place: ' + scenario.label, async ({ configureProvider, context, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: scenario.language, theme: scenario.theme, fontSize: scenario.fontSize })
    const t = optionsMessages[scenario.language]
    const page = await context.newPage()
    await page.setViewportSize({ width: scenario.width, height: scenario.height })
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const baseline = await saved(page)
    await button(t['providers.add']).click()
    const model = page.locator('#provider-model-id'), save = button(t['save.button'])
    await save.click()

    await expectClear(page, model)
    await expect(model).toHaveAttribute('aria-invalid', 'true')
    await expect(model).toHaveAccessibleDescription(t['issue.model-id-empty'])
    await expect(page.locator('.field-error')).toBeInViewport()
    await expect(card(page).getByRole('alert')).toContainText(t['issue.model-id-empty'])
    await expect(page.locator('.save-state')).toHaveAttribute('data-state', 'invalid')
    // What the field asks for is all it shows: a hover does not take the mark away.
    const danger = await page.locator('.field-error').evaluate(node => getComputedStyle(node).color)
    await expect(model).toHaveCSS('border-top-color', danger)
    await model.hover()
    await model.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)))
    await expect(model).toHaveCSS('border-top-color', danger)
    await page.screenshot({ path: info.outputPath('model.png') })

    const name = page.locator('#provider-name'), baseUrl = page.locator('#provider-base-url')
    await name.fill(''); await baseUrl.fill('')
    await save.click()
    await expectClear(page, name)
    await page.screenshot({ path: info.outputPath('three.png') })
    // The card keeps saying what is left while the page is scrolled to its end.
    await page.locator('.settings-content-scroll').evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect(card(page)).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath('scrolled.png') })
    await name.fill('Mine'); await baseUrl.fill('http://127.0.0.1:1/v1')
    await expect(card(page).getByRole('listitem')).toHaveCount(1)
    await expect(name).not.toHaveAttribute('aria-invalid')
    await button(t['general.reviewHere']).click()
    await expectClear(page, model)
    expect(await saved(page)).toEqual(baseline)

    await model.fill('gpt-4.1 ')
    await expect(card(page)).toHaveCount(0)
    await expect(page.locator('.field-error')).toHaveCount(0)
    await save.click()
    await expect(page.locator('.save-state')).toHaveAttribute('data-state', 'saved')
    expect((await saved(page)).providers.at(-1)).toMatchObject({ name: 'Mine', defaultModelId: 'gpt-4.1', models: [{ id: 'gpt-4.1' }] })
})

test('a wrong template and a number elsewhere are found from the page they are on', async ({ configureProvider, context, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await context.newPage()
    await page.setViewportSize({ width: 360, height: 640 })
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await chooseSettingsDestination(page, 'learning')
    const limit = page.locator('#settings-history-limit')
    await limit.fill('50')
    await chooseSettingsDestination(page, 'actions')
    await button('Add action').click()
    const template = page.getByRole('textbox', { name: 'User template', exact: true })
    await template.fill('No placeholder here')
    await choosePageSelect(page.getByRole('combobox', { name: 'Action', exact: true }), 'translate')
    await button('Save changes').press('Enter')
    await expectClear(page, template)
    await expect(template).toHaveAccessibleDescription('The user template must contain {{text}}.')
    await page.screenshot({ path: info.outputPath('template.png') })
    await button('Review History & vocabulary').press('Enter')
    await expectClear(page, limit)
    await expect(limit).toHaveAccessibleDescription('Enter 100 or more.')
    await page.screenshot({ path: info.outputPath('limit.png') })
})
