import type { Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from '../fixtures/extension'
import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'

/**
 * A service preset fills in the connection, and a model no catalog knows can be
 * answered where it is shown. The fixture server stands in for models.dev; no
 * vendor is contacted.
 */
async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    return page
}
const combobox = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })

test('a provider is set up from a preset with the keyboard, and updating the catalog brings its reasoning levels', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok' })
    const page = await openSettings(context, extensionId)
    await page.getByRole('button', { name: 'Add provider', exact: true }).focus()
    await page.keyboard.press('Enter')
    const service = combobox(page, 'Service')
    await expect(service).toBeFocused()
    await expect(service).toHaveAccessibleDescription(/Fills in the protocol, endpoint and base URL/)
    await expect(page.getByRole('textbox', { name: 'Provider name', exact: true })).toHaveValue('OpenAI')
    expect(await pageSelectOptions(service)).toEqual(['OpenAI', 'Azure OpenAI', 'Anthropic', 'Google Gemini', 'Grok', 'OpenRouter', 'DeepSeek', 'Alibaba Cloud Model Studio', 'GLM (China)', 'GLM (International)',
        'Kimi (China)', 'Kimi (International)', 'MiniMax (China)', 'MiniMax (International)', 'Custom'])
    await service.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('listbox')).toBeVisible()
    await page.keyboard.type('GLM (I')
    // Typing moves focus on a timer, so wait for the option before confirming it.
    await expect(page.getByRole('option', { name: 'GLM (International)', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('listbox')).toBeHidden()
    await expect(service).toBeFocused()
    await expect(service).toHaveAttribute('data-value', 'glm-global')
    await expect(combobox(page, 'Endpoint')).toHaveAttribute('data-value', 'custom')
    await expect(page.getByRole('textbox', { name: 'Provider name', exact: true })).toHaveValue('GLM (International)')
    await expect(page.getByRole('textbox', { name: 'Base URL', exact: true })).toHaveValue('https://api.z.ai/api/paas/v4')

    await page.getByRole('textbox', { name: /^API key/ }).fill('sk-synthetic')
    const update = page.getByRole('button', { name: 'Update model catalog', exact: true })
    await expect(update).toHaveCount(0)
    await page.getByRole('textbox', { name: 'Model ID', exact: true }).fill('glm-e2e')
    await update.focus()
    await page.keyboard.press('Enter')
    await expect(update).toHaveCount(0)
    await expect(combobox(page, 'Reasoning')).toBeFocused()
    await expect(page.getByRole('region', { name: 'Model catalog' }).getByRole('status')).toHaveText('Catalog updated.')
    expect(await pageSelectOptions(combobox(page, 'Reasoning'))).toEqual(['Provider default', 'low', 'high', 'max'])
    await choosePageSelect(combobox(page, 'Reasoning'), 'effort:high')

    const save = page.getByRole('button', { name: 'Save changes', exact: true })
    await save.click()
    await expect(save).toBeDisabled()
    const stored = await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
    expect(stored.providers.at(-1)).toMatchObject({
        name: 'GLM (International)', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://api.z.ai/api/paas/v4', apiKey: 'sk-synthetic', defaultModelId: 'glm-e2e',
        models: [{ id: 'glm-e2e', generationPreferences: { reasoning: { mode: 'effort', value: 'high' } } }],
    })
})

test('a model the updated catalog still lacks keeps the button in reach and can be customized in place', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', model: 'private-model' })
    const page = await openSettings(context, extensionId)
    const update = page.getByRole('button', { name: 'Update model catalog', exact: true })
    await update.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.unknown-model')).toContainText('up to date and still does not include this model')
    await expect(update).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Customize capabilities', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('.unknown-model')).toHaveCount(0)
    const summary = page.locator('details.capability-editor > summary')
    await expect(summary).toBeFocused()
    await expect(summary).toHaveText('Model capabilities · Custom')
    await expect(page.locator('details.capability-editor')).toHaveAttribute('open')
    await expect(summary).toBeInViewport()
})
