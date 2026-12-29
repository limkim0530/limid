import { choosePageSelect } from '../fixtures/page-controls'
import type { Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { card, expect, expectFreshWorker, keepPanelInTab, selectElementText, stopExtensionWorker, test, trigger, retryTranslation, openTaskOptions } from '../fixtures/extension'
import { chooseSettingsDestination } from '../fixtures/options-navigation'

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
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

test.describe('workspace', () => {
    test('manual translation streams, cancels, retries and copies through the shared worker', async ({ configureProvider, context, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await page.setViewportSize({ width: 410, height: 950 })
        await page.getByRole('textbox', { name: 'Original' }).fill('A sentence to translate.')
        server.holdNextStream()
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await page.getByRole('button', { name: 'Stop', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
        await retryTranslation(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        await page.getByRole('button', { name: 'Copy', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath('sidepanel.png'), fullPage: true })
    })

    test('multiple models and Action overrides compile into the requested model parameters', async ({ configureProvider, context, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        await options.setViewportSize({ width: 1200, height: 960 })
        await options.getByRole('button', { name: 'Add model', exact: true }).click()
        await options.getByRole('textbox', { name: 'Model ID', exact: true }).fill('o3-mini')
        await choosePageSelect(options.getByLabel('Reasoning', { exact: true }), 'effort:high')
        await saveSettings(options)
        await options.screenshot({ path: testInfo.outputPath('providers.png'), fullPage: true })
        await options.getByRole('button', { name: 'Actions', exact: true }).click()
        await choosePageSelect(options.getByRole('combobox', { name: 'Action', exact: true }), 'summarize')
        await options.getByRole('button', { name: 'Add override', exact: true }).click()
        await choosePageSelect(options.getByLabel('Provider and model'), { label: 'E2E provider / o3-mini' })
        await choosePageSelect(options.getByLabel('Reasoning', { exact: true }), 'effort:low')
        await saveSettings(options)
        const page = await openWorkspace(context, extensionId)
        await openTaskOptions(page); await choosePageSelect(page.getByLabel('Model', { exact: true }), 'o3-mini')
        await openTaskOptions(page); await choosePageSelect(page.getByLabel('Action', { exact: true }), 'summarize')
        await page.getByRole('textbox', { name: 'Original' }).fill('A passage to summarize.')
        await page.getByRole('button', { name: 'Run action', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const body = server.requests[0]!.body as Record<string, unknown>
        expect(body.model).toBe('o3-mini')
        expect(body.reasoning_effort).toBe('low')
        expect(body.messages).toEqual([{ role: 'system', content: expect.stringContaining('Write a summary of the text') }, { role: 'user', content: 'A passage to summarize.' }])
    })

    test('custom templates validate, reorder and substitute source text only once', async ({ configureProvider, context, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        await options.getByRole('button', { name: 'Actions', exact: true }).click()
        await options.getByRole('button', { name: 'Add action', exact: true }).click()
        await options.getByRole('textbox', { name: 'Action name' }).fill('Explain simply')
        await options.getByRole('textbox', { name: 'System template' }).fill('{{text}}')
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.getByRole('alert')).toContainText('Original text belongs in the user template')
        await options.getByRole('textbox', { name: 'System template' }).fill('Use {{target}}.')
        await options.getByRole('textbox', { name: 'User template' }).fill('Explain: {{text}}')
        await options.getByRole('button', { name: 'Reorder actions', exact: true }).click()
        await options.getByRole('button', { name: 'Move Explain simply up', exact: true }).click()
        await saveSettings(options)
        await options.screenshot({ path: testInfo.outputPath('actions.png'), fullPage: true })
        const page = await openWorkspace(context, extensionId)
        await openTaskOptions(page); await choosePageSelect(page.getByLabel('Action', { exact: true }), { label: 'Explain simply' })
        await page.getByRole('textbox', { name: 'Original' }).fill('Keep {{target}} literal.')
        await page.getByRole('button', { name: 'Run action', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        const body = server.requests[0]!.body as { messages: { role: string; content: string }[] }
        expect(body.messages).toEqual([{ role: 'system', content: 'Use Simplified Chinese.' }, { role: 'user', content: 'Explain: Keep {{target}} literal.' }])
        const names = await options.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).actions.map((action) => action.name))
        expect(names).toEqual(['Translate', 'Polish', 'Summarize', 'Analyze', 'Big Bang', 'Explain simply', 'Make Sentences'])
    })

    test('two settings pages preserve the losing edit and display a revision conflict', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const first = await openSettings(context, extensionId)
        const second = await openSettings(context, extensionId)
        await first.getByRole('textbox', { name: 'Provider name' }).fill('First edit')
        await second.getByRole('textbox', { name: 'Provider name' }).fill('Second edit')
        await saveSettings(first)
        await expect(second.getByRole('alert').filter({ hasText: 'Settings changed in another page' })).toBeVisible()
        await second.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(second.getByRole('textbox', { name: 'Provider name' })).toHaveValue('Second edit')
        const savedName = await first.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).providers[0]?.name)
        expect(savedName).toBe('First edit')
        await second.getByRole('button', { name: 'Discard edits & load latest' }).click()
        await expect(second.getByRole('textbox', { name: 'Provider name' })).toHaveValue('First edit')
    })

    test('settings updates reach an open workspace without overwriting local input or languages', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await page.getByRole('textbox', { name: 'Original' }).fill('Keep my draft.')
        await choosePageSelect(page.getByLabel('From', { exact: true }), 'fr')
        const options = await openSettings(context, extensionId)
        await options.getByRole('textbox', { name: 'Provider name' }).fill('Renamed provider')
        await saveSettings(options)
        await expect(page.getByLabel('Provider', { exact: true })).toHaveText('Renamed provider')
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Keep my draft.')
        await expect(page.getByLabel('From', { exact: true })).toHaveAttribute("data-value", 'fr')
    })

    test('draft and result survive reopening without issuing another request', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        let page = await openWorkspace(context, extensionId)
        await page.getByRole('textbox', { name: 'Original' }).fill('Remember this workspace.')
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect.poll(() => page.evaluate(async () => {
            const { id } = await chrome.windows.getCurrent(), key = `workbench.window.${id}`
            const value = (await chrome.storage.session.get(key))[key] as { draft?: { text: string; result?: string } } | undefined
            return value?.draft
        })).toMatchObject({ text: 'Remember this workspace.', result: '敏捷的棕色狐狸跳过了懒狗。' })
        await page.close()
        page = await openWorkspace(context, extensionId)
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Remember this workspace.')
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        expect(server.requests).toHaveLength(1)
    })

    test('closing the workspace cancels its request', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await page.getByRole('textbox', { name: 'Original' }).fill('Stop when I close.')
        server.holdNextStream()
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await page.close()
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
    })

    test('workspace draft and translation recover after the actual worker stops', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await page.getByRole('textbox', { name: 'Original' }).fill('Retain this across a worker restart.')
        await expect.poll(async () => page.evaluate(async () => {
            const browserWindow = await chrome.windows.getCurrent()
            const key = `workbench.window.${browserWindow.id}`
            const data = (await chrome.storage.session.get(key))[key] as { draft?: { text?: string } } | undefined
            return data?.draft?.text
        })).toBe('Retain this across a worker restart.')
        await stopExtensionWorker(context, serviceWorker, page)
        await page.reload()
        await expectFreshWorker(context, serviceWorker)
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Retain this across a worker restart.')
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    })

    test('Quick UI transfers a stopped snapshot without starting a second request', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const source = await openFixturePage()
        await selectElementText(source, '#para')
        server.holdNextStream()
        await trigger(source).click()
        await expect(card(source).locator('.ai-card__text')).toContainText('敏捷')
        await keepPanelInTab(context)
        await card(source).getByRole('button', { name: 'Open in side panel', exact: true }).click()
        await expect(card(source)).toHaveCount(0)
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
        const page = await openWorkspace(context, extensionId)
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue(/quick brown fox/)
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
        expect(server.requests).toHaveLength(1)
    })

    test('an incoming task directly opens and preserves the existing workspace for Back', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await page.getByRole('textbox', { name: 'Original' }).fill('My existing work')
        await page.evaluate(async () => {
            const current = await chrome.windows.getCurrent()
            const key = `workbench.window.${current.id}`
            const session = (await chrome.storage.session.get(key))[key] as Record<string, unknown> | undefined
            await chrome.storage.session.set({ [key]: { ...session, schemaVersion: 2, pending: { id: 'fixture-handoff', createdAt: Date.now(), snapshot: { outputRenderingFormat: 'inherit' as const, text: 'Incoming work', sourceLanguage: 'auto', targetLanguage: 'ja', result: 'Partial result', status: 'cancelled', providerId: 'e2e', modelId: 'gpt-4o-mini', actionId: 'translate' } } } })
        })
        await expect(page.getByRole('button', { name: 'Replace current task' })).toHaveCount(0)
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Incoming work')
        await expect(page.locator('.translation-result')).toHaveText('Partial result')
        await page.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('My existing work')
        await page.getByRole('button', { name: 'Forward', exact: true }).click()
        await expect(page.locator('.translation-result')).toHaveText('Partial result')
        expect(server.requests).toHaveLength(0)
    })

    test('connection test uses the shared stream and surfaces authorization failures', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        let page = await openSettings(context, extensionId)
        await page.getByRole('button', { name: 'Test connection', exact: true }).click()
        await expect(page.getByRole('status').filter({ hasText: 'Connection successful' })).toBeVisible()
        expect(server.requests).toHaveLength(1)
        await page.close()
        await configureProvider({ apiKey: 'sk-401' })
        page = await openSettings(context, extensionId)
        await page.getByRole('button', { name: 'Test connection', exact: true }).click()
        await expect(page.getByRole('alert')).toContainText(/key/i)
    })

    test('connection test uses the values on screen without saving them', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-401', language: 'en' })
        const page = await openSettings(context, extensionId)
        const stored = () => page.evaluate(async () => JSON.stringify((await chrome.storage.local.get('settings')).settings))
        const before = await stored()
        await page.getByLabel('API key', { exact: true }).fill('sk-ok')
        await page.getByRole('button', { name: 'Add model', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Test connection', exact: true })).toBeDisabled()
        await page.getByLabel('Model ID', { exact: true }).fill('unsaved-model')
        await expect(page.getByRole('combobox', { name: 'Test model', exact: true })).toHaveText('unsaved-model')
        await page.getByRole('button', { name: 'Test connection', exact: true }).click()
        await expect(page.getByRole('status').filter({ hasText: 'Connection successful' })).toBeVisible()
        expect(server.requests).toHaveLength(1)
        expect(server.requests[0]!.headers.authorization).toBe('Bearer sk-ok')
        expect(server.requests[0]!.body).toMatchObject({ model: 'unsaved-model' })
        await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled()
        expect(await stored()).toBe(before)
        // The section follows the model configuration it tests.
        const order = await page.locator('#provider-model-id, #connection-test-heading').evaluateAll(nodes => nodes.map(node => node.id))
        expect(order).toEqual(['provider-model-id', 'connection-test-heading'])
    })
})

test.describe('workbench disclosures', () => {
    test('sets a provider and action without running, then keeps the Stop button and result provenance', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openWorkspace(context, extensionId)
        await page.setViewportSize({ width: 375, height: 760 })
        await page.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            const second = { ...settings.providers[0]!, id: 'second', name: 'Second provider', defaultModelId: 'second-model',
                models: [{ id: 'second-model', generationPreferences: { reasoning: { mode: 'provider-default' as const } } }] }
            settings.providers.push(second)
            settings.revision += 1
            await chrome.storage.local.set({ settings })
        })
        const options = page.locator('.task-options-trigger')
        const action = page.getByRole('combobox', { name: 'Action', exact: true })
        const source = page.getByRole('textbox', { name: 'Original' })
        const first = 'The task that produced this result.'
        await source.fill(first)
        await expect(options).toHaveAttribute('aria-expanded', 'false')
        await expect(action).toHaveCount(0)
        await options.focus(); await page.keyboard.press('Enter')
        await expect(action).toBeFocused()
        await choosePageSelect(page.getByRole('combobox', { name: 'Provider', exact: true }), 'second')
        await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveAttribute("data-value", 'second-model')
        await choosePageSelect(action, 'polish')
        await action.focus(); await page.keyboard.press('Escape')
        await expect(options).toBeFocused()
        await expect(options).toHaveAttribute('aria-expanded', 'false')
        await expect(options).toHaveAccessibleName('Polish · second-model')
        await expect(source).toHaveValue(first)
        expect(server.requests).toHaveLength(0)

        await options.click(); await source.click()
        await expect(options).toHaveAttribute('aria-expanded', 'false')
        await expect(source).toBeFocused()
        await options.click(); await page.getByRole('button', { name: 'History', exact: true }).click()
        await page.getByRole('button', { name: 'Translate workspace', exact: true }).click()
        await expect(options).toHaveAttribute('aria-expanded', 'false')
        await options.click()
        const button = page.locator('.run-bar > button')
        const release = server.holdNextStream()
        try {
            await button.click()
            await expect(options).toHaveAttribute('aria-expanded', 'false')
            const stop = page.locator('.result-stop')
            await expect(stop).toBeEnabled()
            await expect(page.locator('main')).toHaveAttribute('data-status', 'streaming')
            await stop.click()
            await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
            await expect(page.locator('.translation-result')).not.toBeEmpty()
            expect(server.requests).toHaveLength(1)
        } finally { release() }

        await retryTranslation(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests.at(-1)?.body).toMatchObject({ model: 'second-model' })
        await source.fill('A differently worded draft.')
        await expect(page.locator('.comparison-toggle')).toHaveCount(0)
        await expect(page.locator('.translation-result')).not.toBeEmpty()
        await expect(page.locator('.result-panel')).toContainText('previous')
        expect(server.requests).toHaveLength(2)
    })

    test('brings settings forward from a fresh profile and retains the original draft when configuration arrives', async ({ configureProvider, context, extensionId, server }) => {
        const page = await openWorkspace(context, extensionId)
        const text = page.getByRole('textbox', { name: 'Original' })
        await text.fill('Keep this before configuring anything.')
        await choosePageSelect(page.getByLabel('To', { exact: true }), 'ja')
        await expect(page.getByRole('button', { name: 'Translate', exact: true })).toBeDisabled()
        const notice = page.locator('.configuration-notice')
        await expect(notice).toBeVisible()
        const gaps = await notice.evaluate(node => {
            const box = node.getBoundingClientRect(), language = node.previousElementSibling!.querySelector('button')!.getBoundingClientRect()
            return [box.top - language.bottom, node.parentElement!.querySelector('.source-composer')!.getBoundingClientRect().top - box.bottom]
        })
        for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(7.5)
        await Promise.all(context.pages().filter(tab => tab.url().endsWith('/options.html')).map(tab => tab.close()))
        const [settings] = await Promise.all([
            context.waitForEvent('page'),
            notice.getByRole('button', { name: 'Open settings', exact: true }).click(),
        ])
        await expect.poll(() => settings.url()).toContain('options.html')
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        await expect(notice).toHaveCount(0)
        await expect(text).toHaveValue('Keep this before configuring anything.')
        await expect(page.getByLabel('To', { exact: true })).toHaveAttribute("data-value", 'ja')
        await expect(page.getByRole('button', { name: 'Translate', exact: true })).toBeEnabled()
        expect(server.requests).toHaveLength(0)
    })
})

test('the original is as high as its text, up to a share of the panel, and yields to Translate in a short window', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const page = await openWorkspace(context, extensionId)
    const text = page.getByRole('textbox', { name: 'Original' }), translate = page.locator('.run-bar > .primary')
    const height = () => text.evaluate(node => node.getBoundingClientRect().height)
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `Line ${i + 1}`).join('\n')
    const line = 14 * 1.6
    for (const panel of [900, 1260]) {
        await page.setViewportSize({ width: 420, height: panel })
        for (const [value, expected] of [['', 4 * line + 8], ['Neon', 4 * line + 8], [lines(6), 6 * line + 8], [lines(60), panel * .26]] as const) {
            await text.fill(value)
            await expect.poll(height).toBeCloseTo(expected, 0)
        }
        expect(await text.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
    }

    await page.setViewportSize({ width: 320, height: 480 })
    await expect(translate).toBeInViewport({ ratio: 1 })
    expect(await height()).toBeGreaterThanOrEqual(48)
    expect(await height()).toBeLessThan(480 * .26 - 5)
    const gap = await text.evaluate(node => document.querySelector('.run-bar')!.getBoundingClientRect().top - node.getBoundingClientRect().bottom)
    expect(gap).toBeGreaterThan(0)

    await page.setViewportSize({ width: 420, height: 900 })
    await text.fill('Neon')
    await expect.poll(height).toBeCloseTo(4 * line + 8, 0)
    const box = (await text.boundingBox())!
    await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 4, box.y + box.height + 76, { steps: 4 })
    await page.mouse.up()
    await expect.poll(height).toBeCloseTo(4 * line + 88, 0)
    await text.fill(lines(12))
    await expect.poll(height).toBeCloseTo(4 * line + 88, 0)
})

test('opens provider management with the keyboard and reuses the Options draft', async ({ configureProvider, context, extensionId, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const panel = await openWorkspace(context, extensionId)
    await panel.setViewportSize({ width: 375, height: 760 })
    const source = panel.getByRole('textbox', { name: 'Original' })
    await source.fill('Keep this translation while configuring a provider.')
    await panel.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect.poll(() => serviceWorker.evaluate(async () => {
        const sessions = await chrome.storage.session.get(null)
        return Object.values(sessions).some(value => {
            if (!value || typeof value !== 'object' || !('draft' in value)) return false
            const draft = value.draft
            return !!draft && typeof draft === 'object' && 'status' in draft && draft.status === 'completed'
        })
    })).toBe(true)
    const result = await panel.locator('.translation-result').innerText()
    const snapshot = async () => ({
        local: await serviceWorker.evaluate(() => chrome.storage.local.get(null)),
        session: await serviceWorker.evaluate(() => chrome.storage.session.get(null)),
        permissions: await serviceWorker.evaluate(() => chrome.permissions.getAll()),
        rows: await nativePublicRows(serviceWorker),
        requests: server.requests.length,
    })
    const before = await snapshot()
    const optionsUrl = `chrome-extension://${extensionId}/options.html`
    for (const page of context.pages().filter(page => page.url() === optionsUrl)) await page.close()

    const disclosure = panel.locator('.task-options-trigger')
    const manage = panel.getByRole('button', { name: 'Manage providers', exact: true })
    const model = panel.getByRole('combobox', { name: 'Model', exact: true })
    await expect(manage).toHaveCount(0)
    await disclosure.press('Enter')
    await expect(manage).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Apply defaults from settings', exact: true })).toHaveCount(0)
    await model.focus()
    await panel.keyboard.press('Tab')
    await expect(manage).toBeFocused()
    const [options] = await Promise.all([context.waitForEvent('page'), panel.keyboard.press('Enter')])
    await options.waitForURL(optionsUrl)
    const heading = options.getByRole('heading', { name: 'Providers', exact: true, level: 2 })
    const name = options.getByRole('textbox', { name: 'Provider name', exact: true })
    await expect(heading).toBeVisible()
    await name.fill('Provider name kept as a draft')
    const identity = () => serviceWorker.evaluate(url => chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] }), optionsUrl)
    const opened = await identity()
    expect(opened).toHaveLength(1)
    const [openedDocument] = opened
    if (!openedDocument) throw new Error('Expected the opened Options document')

    await panel.bringToFront()
    await manage.click()
    await expect.poll(() => serviceWorker.evaluate(async id => (await chrome.tabs.get(id))?.active, openedDocument.tabId)).toBe(true)
    await expect(name).toBeFocused()
    await expect(name).toHaveValue('Provider name kept as a draft')

    await chooseSettingsDestination(options, 'appearance')
    const dark = options.getByRole('radio', { name: 'Dark', exact: true })
    await dark.check()
    await dark.focus()
    await panel.bringToFront()
    await panel.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect.poll(() => serviceWorker.evaluate(async id => (await chrome.tabs.get(id))?.active, openedDocument.tabId)).toBe(true)
    await expect(dark).toBeChecked()
    await expect(options.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled()

    await panel.bringToFront()
    await disclosure.click()
    await manage.click()
    await expect(heading).toBeFocused()
    expect(await identity()).toEqual(opened)
    await expect(name).toHaveValue('Provider name kept as a draft')
    await chooseSettingsDestination(options, 'appearance')
    await expect(dark).toBeChecked()
    await expect(source).toHaveValue('Keep this translation while configuring a provider.')
    await expect(panel.locator('.translation-result')).toHaveText(result)
    expect(await snapshot()).toEqual(before)

    await saveSettings(options)
    await expect(panel.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(panel.locator('.translation-result')).toHaveText(result)
    expect(server.requests).toHaveLength(before.requests)
})
