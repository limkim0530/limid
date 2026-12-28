import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from '../fixtures/extension'

/**
 * The remote model catalog. The fixture server stands in for models.dev. Two
 * OpenAI-compatible models that the packaged catalog lacks gain their controls
 * from the remote catalog; the compiled request follows the remote profile; a
 * custom profile still wins; a second refresh answers 304; clearing returns to
 * the unknown-model profile.
 */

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

async function storedCatalog(page: Page): Promise<{ fetchedAt: string; etag?: string; count: number } | undefined> {
    return page.evaluate(async () => {
        const raw: unknown = await chrome.storage.local.get('capabilityCatalog')
        const { capabilityCatalog } = raw as { capabilityCatalog?: { fetchedAt: string; etag?: string; catalog: { entries: unknown[] } } }
        return capabilityCatalog ? { fetchedAt: capabilityCatalog.fetchedAt, ...(capabilityCatalog.etag ? { etag: capabilityCatalog.etag } : {}), count: capabilityCatalog.catalog.entries.length } : undefined
    })
}

const card = (page: Page) => page.getByRole('region', { name: 'Model catalog' })
const editor = (page: Page) => page.locator('details.capability-editor')
const reasoning = (page: Page) => page.getByLabel('Reasoning', { exact: true })
const reasoningOptions = (page: Page) => pageSelectOptions(reasoning(page))

test.describe('remote model catalog', () => {
    test('refresh fills in unknown models, the request follows the remote profile, 304 keeps the store, a custom profile wins, clear resets', async ({ configureProvider, context, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', model: 'glm-e2e' })
        const options = await openSettings(context, extensionId)

        // 1. Not fetched: unknown model, only the provider default.
        await expect(card(options)).toContainText(/Built-in: catalog \d{4}-\d{2}-\d{2}/)
        await expect(card(options)).toContainText('Remote: not fetched')
        await expect(card(options).getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0)
        await expect(editor(options).locator('summary')).toHaveText('Model capabilities · Unknown model')
        expect(await reasoningOptions(options)).toEqual(['Provider default'])
        expect(await storedCatalog(options)).toBeUndefined()

        await card(options).getByRole('button', { name: 'Refresh', exact: true }).click()
        await expect(card(options).getByRole('status')).toHaveText('Catalog updated.')
        await expect(card(options)).toContainText(/Remote: models\.dev \d{4}-\d{2}-\d{2} · 8 models/)
        await expect(editor(options).locator('summary')).toHaveText(/Model capabilities · Remote catalog \(models\.dev \d{4}-\d{2}-\d{2}\)/)
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'low', 'high', 'max'])
        const first = await storedCatalog(options)
        expect(first).toMatchObject({ count: 8, etag: '"e2e-catalog-1"' })
        await choosePageSelect(reasoning(options), 'effort:high')
        await options.screenshot({ path: testInfo.outputPath('catalog-card.png'), fullPage: true })
        await saveSettings(options)
        await translateOnce(context, extensionId, 'First request.')
        expect(server.requests[0]!.body).toMatchObject({ model: 'glm-e2e', reasoning_effort: 'high' })
        expect(server.requests[0]!.body).not.toHaveProperty('thinking')

        // 2. A switch model from the remote catalog: thinking.type on the wire.
        await options.getByLabel('Model ID', { exact: true }).fill('kimi-e2e')
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'On'])
        await choosePageSelect(reasoning(options), 'disabled')
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Second request.')
        const second = server.requests[1]!.body as Record<string, unknown>
        expect(second).toMatchObject({ model: 'kimi-e2e', thinking: { type: 'disabled' } })
        expect(second).not.toHaveProperty('reasoning_effort')
        expect(second).not.toHaveProperty('enable_thinking')

        // 3. A second refresh is answered 304: nothing is rewritten.
        await card(options).getByRole('button', { name: 'Refresh', exact: true }).click()
        await expect(card(options).getByRole('status')).toHaveText('Already up to date.')
        expect(await storedCatalog(options)).toEqual(first)

        // 4. A custom profile beats the remote one; resetting returns to it.
        await editor(options).locator('summary').click()
        await editor(options).getByRole('button', { name: 'Customize', exact: true }).click()
        await expect(options.getByLabel('Parameter style', { exact: true })).toHaveAttribute("data-value", 'compat.thinking-type')
        await choosePageSelect(options.getByLabel('Parameter style', { exact: true }), 'none')
        // `none` still expresses an always-on switch; drop the control entirely so no thinking field can be sent.
        await choosePageSelect(options.getByLabel('Reasoning control', { exact: true }), 'unsupported')
        expect(await reasoningOptions(options)).toEqual(['Provider default'])
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Third request.')
        expect(server.requests[2]!.body).not.toHaveProperty('thinking')
        await editor(options).getByRole('button', { name: 'Reset to catalog', exact: true }).click()
        await expect(editor(options).locator('summary')).toHaveText(/Remote catalog/)
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'On'])
        await choosePageSelect(reasoning(options), 'disabled')
        await saveSettings(options)

        // 5. Clear: back to the unknown profile; the switch selection is reset with a warning; no thinking field is sent.
        await card(options).getByRole('button', { name: 'Clear', exact: true }).click()
        await expect(card(options).getByRole('status')).toHaveText('Catalog cleared.')
        await expect(card(options)).toContainText('Remote: not fetched')
        await expect(editor(options).locator('summary')).toHaveText('Model capabilities · Unknown model')
        expect(await reasoningOptions(options)).toEqual(['Provider default'])
        await expect(options.getByRole('status').filter({ hasText: 'provider default is used' })).toBeVisible()
        expect(await storedCatalog(options)).toBeUndefined()
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Fourth request.')
        expect(server.requests[3]!.body).not.toHaveProperty('thinking')
        expect(server.requests[3]!.body).not.toHaveProperty('reasoning_effort')
        // The fixture only records protocol calls: catalog downloads never appear here.
        expect(server.requests).toHaveLength(4)
    })

    test('a packaged model works without any refresh; a refresh replaces its profile and clear returns to it', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', model: 'glm-5.3' })
        const options = await openSettings(context, extensionId)
        const summary = editor(options).locator('summary')
        await expect(summary).toHaveText(/Model capabilities · Built-in profile \(catalog \d{4}-\d{2}-\d{2}\)/)
        const packaged = await reasoningOptions(options)
        expect(packaged).toContain('high')
        expect(packaged).not.toContain('refreshed')
        await choosePageSelect(reasoning(options), 'effort:high')
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Packaged profile.')
        expect(server.requests[0]!.body).toMatchObject({ model: 'glm-5.3', reasoning_effort: 'high' })

        await card(options).getByRole('button', { name: 'Refresh', exact: true }).click()
        await expect(summary).toHaveText(/Model capabilities · Remote catalog/)
        expect(await reasoningOptions(options)).toContain('refreshed')
        await choosePageSelect(reasoning(options), 'effort:refreshed')
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Refreshed profile.')
        expect(server.requests[1]!.body).toMatchObject({ model: 'glm-5.3', reasoning_effort: 'refreshed' })

        await card(options).getByRole('button', { name: 'Clear', exact: true }).click()
        await expect(summary).toHaveText(/Model capabilities · Built-in profile/)
        expect(await reasoningOptions(options)).toEqual(packaged)
        await options.close()
        await translateOnce(context, extensionId, 'Packaged profile again.')
        expect(server.requests[2]!.body).not.toHaveProperty('reasoning_effort')
    })

    test('a Responses provider gains the codex profile from the remote catalog and compiles its effort ladder', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-ok', model: 'gpt-e2e-codex' })
        const options = await openSettings(context, extensionId)
        await expect(editor(options).locator('summary')).toHaveText('Model capabilities · Unknown model')
        expect(await reasoningOptions(options)).toEqual(['Provider default'])

        await card(options).getByRole('button', { name: 'Refresh', exact: true }).click()
        await expect(card(options).getByRole('status')).toHaveText('Catalog updated.')
        // Three Chat entries, one Responses entry (the codex model gets no Chat twin) and two Grok models on both protocols.
        await expect(card(options)).toContainText(/Remote: models\.dev \d{4}-\d{2}-\d{2} · 8 models/)
        await expect(editor(options).locator('summary')).toHaveText(/Model capabilities · Remote catalog \(models\.dev \d{4}-\d{2}-\d{2}\)/)
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'low', 'medium', 'high', 'xhigh'])
        await choosePageSelect(reasoning(options), 'effort:xhigh')
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Codex request.')
        const sent = server.requests[0]!
        expect(sent.protocol).toBe('openai-responses')
        expect(sent.body).toMatchObject({ model: 'gpt-e2e-codex', reasoning: { effort: 'xhigh' }, store: false })
        expect(sent.body).not.toHaveProperty('reasoning_effort')

        // The editor offers only the two Responses styles for a custom profile.
        await editor(options).locator('summary').click()
        await editor(options).getByRole('button', { name: 'Customize', exact: true }).click()
        const style = options.getByLabel('Parameter style', { exact: true })
        await expect(style).toHaveAttribute("data-value", 'openai-responses.reasoning-effort')
        expect(await pageSelectOptions(style)).toEqual(['None · no reasoning fields are sent', 'reasoning.effort (OpenAI Responses)'])
    })

    test('Grok gains its thinking levels on Responses and Chat; only a model with a `none` level can turn thinking off', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'openai-responses', apiKey: 'sk-ok', model: 'grok-e2e' })
        const options = await openSettings(context, extensionId)
        await expect(editor(options).locator('summary')).toHaveText('Model capabilities · Unknown model')
        await card(options).getByRole('button', { name: 'Refresh', exact: true }).click()
        await expect(card(options).getByRole('status')).toHaveText('Catalog updated.')
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'low', 'medium', 'high', 'xhigh'])
        await choosePageSelect(reasoning(options), 'effort:low')
        await saveSettings(options)
        await translateOnce(context, extensionId, 'Low effort.')
        expect(server.requests[0]!.protocol).toBe('openai-responses')
        expect(server.requests[0]!.body).toMatchObject({ model: 'grok-e2e', reasoning: { effort: 'low' }, store: false })

        await options.getByLabel('Model ID', { exact: true }).fill('grok-e2e-off')
        expect(await reasoningOptions(options)).toEqual(['Provider default', 'Off', 'low', 'medium', 'high', 'xhigh'])
        await choosePageSelect(reasoning(options), 'disabled')
        await saveSettings(options)
        await translateOnce(context, extensionId, 'No thinking.')
        expect(server.requests[1]!.body).toMatchObject({ model: 'grok-e2e-off', reasoning: { effort: 'none' } })
        await options.close()

        await configureProvider({ apiKey: 'sk-ok', model: 'grok-e2e' })
        const chat = await openSettings(context, extensionId)
        expect(await reasoningOptions(chat)).toEqual(['Provider default', 'low', 'medium', 'high', 'xhigh'])
        await choosePageSelect(reasoning(chat), 'effort:medium')
        await saveSettings(chat)
        await translateOnce(context, extensionId, 'Chat request.')
        expect(server.requests[2]!.protocol).toBe('openai-chat')
        expect(server.requests[2]!.body).toMatchObject({ model: 'grok-e2e', reasoning_effort: 'medium' })
    })
})
