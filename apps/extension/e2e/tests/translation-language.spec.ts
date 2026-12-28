import type { Settings, WorkbenchSession } from '@limid/contracts'
import type { BrowserContext, Page, Worker } from '@playwright/test'
import { card, expect, keepPanelInTab, selectElementText, stopExtensionWorker, test, trigger } from '../fixtures/extension'
import { choosePageSelect } from '../fixtures/page-controls'
import { openGeneralGroup } from '../fixtures/options-navigation'

async function automatic(worker: Worker, targetLanguage = 'auto') {
    await worker.evaluate(async targetLanguage => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        settings.revision++
        settings.translation = { sourceLanguage: 'auto', targetLanguage, autoTargets: { first: 'zh-Hans', second: 'en' } }
        settings.vocabulary.autoCollect = true
        await chrome.storage.local.set({ settings })
    }, targetLanguage)
}
async function panel(context: BrowserContext, extensionId: string) {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original', exact: true })).toBeEnabled()
    return page
}
async function translate(page: Page, text: string, target: string) {
    await page.getByRole('textbox', { name: 'Original', exact: true }).fill(text)
    await page.locator('.run-bar button.primary').click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect(page.locator('.result-language')).toHaveAttribute('data-target-language', target)
}
async function session(page: Page) {
    return page.evaluate(async () => {
        const current = await chrome.windows.getCurrent(), key = `workbench.window.${current.id}`
        return (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined
    })
}

test.describe('actual language intent, requests and direct transfer', () => {
    for (const [text, target, name] of [['设备', 'en', 'English'], ['device', 'zh-Hans', 'Simplified Chinese']] as const) {
        test(`automatic ${text} uses ${target} in the prompt, result, history and vocabulary`, async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
            await configureProvider({ apiKey: 'sk-language', language: 'en' })
            await automatic(serviceWorker)
            const page = await panel(context, extensionId)
            await translate(page, text, target)
            expect(server.requests).toHaveLength(1)
            const body = server.requests[0]!.body as { messages: { content: string }[] }
            expect(body.messages[0]!.content).toContain('explained in ' + name)
            const rows = await page.evaluate(async () => {
                const history: { payload: { items: { targetLanguage: string }[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 10 } })
                const vocabulary: { payload: { items: { targetLanguage: string }[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 10 } })
                return { history: history.payload.items, vocabulary: vocabulary.payload.items }
            })
            expect(rows.history).toHaveLength(1); expect(rows.history[0]?.targetLanguage).toBe(target)
            expect(rows.vocabulary).toHaveLength(1); expect(rows.vocabulary[0]?.targetLanguage).toBe(target)
            await expect.poll(async () => (await session(page))?.draft?.targetLanguage).toBe('auto')
            expect((await session(page))?.draft?.autoTargets).toEqual({ first: 'zh-Hans', second: 'en' })
        })
    }
    for (const [text, target] of [['设备', 'zh-Hans'], ['device', 'en']] as const) {
        test(`fixed ${target} stays fixed for same-language ${text}`, async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
            await configureProvider({ apiKey: 'sk-language', language: 'en' }); await automatic(serviceWorker, target)
            const page = await panel(context, extensionId); await translate(page, text, target)
            await expect(page.locator('.result-language')).toHaveAttribute('data-source-kind', 'unknown')
            const body = server.requests[0]!.body as { messages: { content: string }[] }
            expect(body.messages[0]!.content).toContain('translations for all examples or none')
            expect(server.requests).toHaveLength(1)
        })
    }
    test('ambiguous sources retain the direction without a fallback paragraph', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-language', language: 'en' }); await automatic(serviceWorker)
        const workspace = await panel(context, extensionId)
        await translate(workspace, '123', 'zh-Hans')
        const page = await openFixturePage()
        await page.locator('#para').evaluate(node => { node.textContent = '123' })
        await selectElementText(page, '#para'); await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        for (const root of [workspace.locator('main'), card(page)]) {
            await expect(root.locator('.result-language')).toHaveAttribute('data-source-kind', 'unknown')
            await expect(root.locator('.result-language')).toHaveAttribute('data-target-language', 'zh-Hans')
            await expect(root.locator('.result-language-note, .ai-card__feedback p')).toHaveCount(0)
        }
    })

    test('Quick directly transfers a frozen automatic result, Back and reopening issue no new request', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-language', language: 'en' }); await automatic(serviceWorker)
        let workspace = await panel(context, extensionId); await translate(workspace, '设备', 'en')
        const page = await openFixturePage()
        await page.locator('#para').evaluate(node => { node.textContent = 'device' })
        await selectElementText(page, '#para'); await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.result-language')).toHaveAttribute('data-target-language', 'zh-Hans')
        await serviceWorker.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.revision++; settings.translation.autoTargets = { first: 'fr', second: 'ja' }
            await chrome.storage.local.set({ settings })
        })
        await keepPanelInTab(context)
        await card(page).getByRole('button', { name: 'Open in side panel', exact: true }).click()
        await expect(workspace.getByRole('textbox', { name: 'Original', exact: true })).toHaveValue('device')
        await expect(workspace.locator('.result-language')).toHaveAttribute('data-target-language', 'zh-Hans')
        await expect(workspace.locator('.handoff')).toHaveCount(0)
        await workspace.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(workspace.locator('.result-language')).toHaveAttribute('data-target-language', 'en')
        await workspace.getByRole('button', { name: 'Forward', exact: true }).click()
        await expect.poll(async () => (await session(workspace))?.draft?.text).toBe('device')
        expect((await session(workspace))?.draft?.autoTargets).toEqual({ first: 'zh-Hans', second: 'en' })
        await workspace.close(); workspace = await panel(context, extensionId)
        await expect(workspace.locator('.result-language')).toHaveAttribute('data-target-language', 'zh-Hans')
        expect(server.requests).toHaveLength(2)
    })
    test('automatic translation still loads the installed private runtime after the Worker stops', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-language', language: 'en' }); await automatic(serviceWorker)
        const page = await panel(context, extensionId)
        await stopExtensionWorker(context, serviceWorker, page)
        await translate(page, '设备', 'en')
        expect(server.requests).toHaveLength(1)
    })
    test('the actual Settings page rejects the same-language pair and saves a new current pair', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-language', language: 'en' }); await automatic(serviceWorker)
        const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/options.html`)
        await openGeneralGroup(page, 'translation')
        await choosePageSelect(page.getByRole('combobox', { name: 'First language', exact: true }), 'en')
        await expect(page.getByText('Choose two different languages; regional or writing variants of the same language cannot form an automatic pair.', { exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        expect(await serviceWorker.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).translation.autoTargets)).toEqual({ first: 'zh-Hans', second: 'en' })
        await choosePageSelect(page.getByRole('combobox', { name: 'Second language', exact: true }), 'ja')
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect.poll(() => serviceWorker.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).translation.autoTargets)).toEqual({ first: 'en', second: 'ja' })
        expect(server.requests).toHaveLength(0)
    })
})
