import { openGeneralGroup } from '../fixtures/options-navigation'
import { deleteSavedRecord, restoreSavedRecord } from '../fixtures/panel-records'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, expectFreshWorker, selectElementText, stopExtensionWorker, test, trigger, retryTranslation, openResultOptions } from '../fixtures/extension'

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

async function translateInWorkspace(page: Page, text: string): Promise<void> {
    await page.getByRole('textbox', { name: 'Original' }).fill(text)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}

const historyTab = (page: Page) => page.getByRole('button', { name: 'History', exact: true })
const workspaceTab = (page: Page) => page.getByRole('button', { name: 'Translate workspace', exact: true })
const entries = (page: Page) => page.locator('.history-item')

/** Fake speechSynthesis so speech can be observed in a headless browser without voices. */
const speechStub = (): void => {
    const calls: { text: string; lang: string; rate: number; voice: string | null }[] = []
    const cancels: number[] = []
    const voices = [
        { voiceURI: 'stub-en', name: 'Stub English', lang: 'en-US', localService: true, default: true },
        { voiceURI: 'stub-zh', name: 'Stub Chinese', lang: 'zh-CN', localService: true, default: true },
    ]
    class Utterance {
        text: string
        lang = ''
        rate = 1
        voice: { voiceURI: string } | null = null
        onend: ((event: unknown) => void) | null = null
        onerror: ((event: unknown) => void) | null = null
        constructor(text?: string) {
            this.text = text ?? ''
        }
    }
    const synthesis = {
        speaking: false,
        paused: false,
        pending: false,
        getVoices: () => voices,
        speak: (utterance: Utterance) => {
            calls.push({ text: utterance.text, lang: utterance.lang, rate: utterance.rate, voice: utterance.voice?.voiceURI ?? null })
            synthesis.speaking = true
            // Stay active until an explicit test/user cancellation.
        },
        cancel: () => {
            cancels.push(Date.now())
            synthesis.speaking = false
        },
        pause: () => undefined,
        resume: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }
    Object.defineProperty(window, 'speechSynthesis', { value: synthesis, configurable: true })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance, configurable: true })
    Object.assign(window, { __speechCalls: calls, __speechCancels: cancels })
}

const speechCalls = (page: Page) => page.evaluate(() => (window as unknown as { __speechCalls: { text: string; lang: string; rate: number; voice: string | null }[] }).__speechCalls)
const speechCancels = (page: Page) => page.evaluate(() => (window as unknown as { __speechCancels: number[] }).__speechCancels.length)

test.describe('history and speech', () => {
    test('workspace translations are recorded once, survive reopening and a worker restart', async ({ configureProvider, context, extensionId, serviceWorker, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok' })
        let page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'History me.')
        await openResultOptions(page); await expect(page.getByText('Saved to history')).toBeVisible()
        await historyTab(page).click()
        await expect(entries(page)).toHaveCount(1)
        await expect(entries(page).first().locator('.history-text')).toHaveText('History me.')
        await expect(entries(page).first().locator('.history-result')).toContainText('敏捷')
        await expect(page.locator('.history-panel .record-summary [role="status"]')).toHaveText('All history · 1 entry · 0 starred')
        await page.screenshot({ path: testInfo.outputPath('history.png'), fullPage: true })
        await workspaceTab(page).click()
        await retryTranslation(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        await historyTab(page).click()
        await expect(entries(page)).toHaveCount(1)
        await page.close()
        page = await openWorkspace(context, extensionId)
        await historyTab(page).click()
        await expect(entries(page)).toHaveCount(1)
        await stopExtensionWorker(context, serviceWorker, page)
        await page.reload()
        await expectFreshWorker(context, serviceWorker)
        await historyTab(page).click()
        await expect(entries(page)).toHaveCount(1)
        await expect(entries(page).first().locator('.history-text')).toHaveText('History me.')
    })

    test('Quick UI translations enter the same history while connection tests stay out of it', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const source = await openFixturePage()
        await selectElementText(source, '#para')
        await trigger(source).click()
        await expect(card(source)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        const options = await openSettings(context, extensionId)
        await options.getByRole('button', { name: 'Test connection', exact: true }).click()
        await expect(options.getByRole('status').filter({ hasText: 'Connection successful' })).toBeVisible()
        expect(server.requests).toHaveLength(2)
        const page = await openWorkspace(context, extensionId)
        await historyTab(page).click()
        await expect(entries(page)).toHaveCount(1)
        await expect(entries(page).first().locator('.history-text')).toContainText('quick brown fox')
        await expect(entries(page).first()).toHaveAttribute('data-surface', 'quick')
        await expect(page.locator('.history-panel')).not.toContainText('Hello')
    })

    test('history can be searched, reopened into the workspace, deleted and cleared', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'Alpha text.')
        await translateInWorkspace(page, 'Beta text.')
        expect(server.requests).toHaveLength(2)
        await historyTab(page).click()
        await expect(entries(page)).toHaveCount(2)
        await page.getByRole('searchbox', { name: 'Search history' }).fill('alpha')
        await expect(entries(page)).toHaveCount(1)
        await expect(entries(page).first().locator('.history-text')).toHaveText('Alpha text.')
        await restoreSavedRecord(entries(page).first())
        await expect(page.locator('.record-restore')).toHaveCount(0)
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Alpha text.')
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        await historyTab(page).click()
        await page.getByRole('searchbox', { name: 'Search history' }).fill('')
        await expect(entries(page)).toHaveCount(2)
        await deleteSavedRecord(entries(page).first())
        await expect(entries(page)).toHaveCount(1)
        await page.getByRole('button', { name: 'Clear all history', exact: true }).click()
        await page.getByRole('button', { name: 'Delete all entries', exact: true }).click()
        await expect(entries(page)).toHaveCount(0)
        await expect(page.getByText('Translations you complete will appear here.')).toBeVisible()
        await expect(page.locator('.history-panel .record-summary [role="status"]')).toHaveText('All history · 0 entries · 0 starred')
    })

    test('turning history off stops recording and the panel explains it', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        await openGeneralGroup(options, 'learning')
        await options.getByRole('checkbox', { name: 'Save completed translations to history' }).uncheck()
        await saveSettings(options)
        const page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'Do not keep me.')
        await expect(page.getByText('Saved to history')).toHaveCount(0)
        await historyTab(page).click()
        await expect(page.getByText(/History is off/)).toBeVisible()
        await expect(entries(page)).toHaveCount(0)
    })

    test('Listen reads the result and the original through speechSynthesis and Stop cancels', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await context.addInitScript(speechStub)
        const page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'A sentence to translate.')
        await page.getByRole('button', { name: 'Listen', exact: true }).click()
        await expect.poll(async () => (await speechCalls(page)).length).toBe(1)
        expect((await speechCalls(page))[0]).toEqual({ text: '敏捷的棕色狐狸跳过了懒狗。', lang: 'zh-CN', rate: 1, voice: 'stub-zh' })
        await expect(page.locator('.result-actions').getByRole('button', { name: 'Stop reading', exact: true })).toHaveAttribute('aria-pressed', 'true')
        const cancelsBefore = await speechCancels(page)
        await page.locator('.result-actions').getByRole('button', { name: 'Stop reading', exact: true }).click()
        await expect.poll(() => speechCancels(page)).toBeGreaterThan(cancelsBefore)
        await expect(page.getByRole('button', { name: 'Listen', exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Listen to original', exact: true }).click()
        await expect.poll(async () => (await speechCalls(page)).length).toBe(2)
        expect((await speechCalls(page))[1]).toMatchObject({ text: 'A sentence to translate.', lang: 'en-US', voice: 'stub-en' })
    })
})
