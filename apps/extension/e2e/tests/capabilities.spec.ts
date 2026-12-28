import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from '../fixtures/extension'

/**
 * The per-model capability profile editor. An unknown model on an
 * OpenAI-compatible endpoint gains a reasoning ladder through a custom profile;
 * the profile drives the Options controls, the compiled request and the reset
 * behaviour.
 */

const UNKNOWN_MODEL = 'private-finetune-7b'

async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.setViewportSize({ width: 1200, height: 1100 })
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    return page
}

async function saveSettings(page: Page): Promise<void> {
    const button = page.getByRole('button', { name: 'Save changes', exact: true })
    await button.click()
    await expect(button).toBeDisabled()
    await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
}

async function translateOnce(context: BrowserContext, extensionId: string, text: string): Promise<void> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await page.getByRole('textbox', { name: 'Original' }).fill(text)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    await page.close()
}

const editor = (page: Page) => page.locator('details.capability-editor')
const reasoningOptions = (page: Page) => pageSelectOptions(page.getByLabel('Reasoning', { exact: true }))

test.describe('model capability profiles', () => {
    test('customizing an unknown model unlocks an effort ladder that compiles into the request, then a switch, then resets to the catalog', async ({ configureProvider, context, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', model: UNKNOWN_MODEL })
        const options = await openSettings(context, extensionId)

        // 1. Unknown model: only the provider default is offered.
        await expect(editor(options).locator('summary')).toHaveText('Model capabilities · Unknown model')
        expect(await reasoningOptions(options)).toEqual(['Provider default'])
        await editor(options).locator('summary').click()
        await editor(options).getByRole('button', { name: 'Customize', exact: true }).click()
        await expect(editor(options).locator('summary')).toHaveText('Model capabilities · Custom')
        const style = options.getByLabel('Parameter style', { exact: true })
        expect(await pageSelectOptions(style)).toHaveLength(5)
        await choosePageSelect(style, 'openai.reasoning-effort')
        const ladder = options.getByRole('textbox', { name: 'Effort levels (comma-separated)' })
        await ladder.fill('low, medium, high')
        await ladder.blur()
        await choosePageSelect(options.getByLabel('Default level', { exact: true }), 'medium')
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'low', 'medium', 'high'])
        await choosePageSelect(options.getByLabel('Reasoning', { exact: true }), 'effort:high')
        await options.screenshot({ path: testInfo.outputPath('capability-editor.png'), fullPage: true })
        await saveSettings(options)
        await translateOnce(context, extensionId, 'First request.')
        expect(server.requests[0]!.body).toMatchObject({ model: UNKNOWN_MODEL, reasoning_effort: 'high' })

        // 2. A switch style: the same controls become On / Off and the request changes shape.
        await choosePageSelect(style, 'qwen.enable-thinking')
        await expect(options.getByLabel('Reasoning control', { exact: true })).toHaveAttribute("data-value", 'toggle')
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'On'])
        await choosePageSelect(options.getByLabel('Reasoning', { exact: true }), 'enabled')
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Second request.')
        const second = server.requests[1]!.body as Record<string, unknown>
        expect(second.enable_thinking).toBe(true)
        expect(second).not.toHaveProperty('reasoning_effort')

        // 3. Reset: the profile is gone, the incompatible preference is reset with a warning, no thinking field is sent.
        await editor(options).getByRole('button', { name: 'Reset to catalog', exact: true }).click()
        await expect(editor(options).locator('summary')).toHaveText('Model capabilities · Unknown model')
        expect(await reasoningOptions(options)).toEqual(['Provider default'])
        await expect(options.getByRole('status').filter({ hasText: 'does not expose a reasoning on/off switch' })).toBeVisible()
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Third request.')
        const third = server.requests[2]!.body as Record<string, unknown>
        expect(third).not.toHaveProperty('enable_thinking')
        expect(third).not.toHaveProperty('reasoning_effort')
        const stored = await options.evaluate(async () => {
            const raw: unknown = await chrome.storage.local.get('settings')
            const { settings } = raw as { settings: { providers: { models: Record<string, unknown>[] }[] } }
            return settings.providers[0]!.models[0]!
        })
        expect(stored).not.toHaveProperty('capabilities')
    })

    test('a known model starts from its built-in profile and a shorter ladder narrows the controls', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ protocol: 'anthropic-messages', apiKey: 'sk-ok', model: 'claude-opus-5' })
        const options = await openSettings(context, extensionId)
        await expect(editor(options).locator('summary')).toHaveText(/^Model capabilities · Built-in profile \(catalog \d{4}-\d{2}-\d{2}\)$/)
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'low', 'medium', 'high', 'xhigh', 'max'])
        await editor(options).locator('summary').click()
        await editor(options).getByRole('button', { name: 'Customize', exact: true }).click()
        await expect(options.getByLabel('Parameter style', { exact: true })).toHaveAttribute("data-value", 'anthropic.adaptive-effort')
        const ladder = options.getByRole('textbox', { name: 'Effort levels (comma-separated)' })
        await expect(ladder).toHaveValue('low, medium, high, xhigh, max')
        await ladder.fill('low, medium, high')
        await ladder.blur()
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'low', 'medium', 'high'])
        await saveSettings(options)
        await editor(options).getByRole('button', { name: 'Reset to catalog', exact: true }).click()
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'low', 'medium', 'high', 'xhigh', 'max'])
    })
})
