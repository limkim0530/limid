import type { Settings, WorkbenchSession, WorkbenchSnapshot } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { expect, openTaskOptions, test } from '../fixtures/extension'
import { chooseGeneralGroup } from '../fixtures/options-navigation'
import { timerClock } from '../fixtures/timer-clock'
import { choosePageSelect } from '../fixtures/page-controls'
import { cleanupSettingsReplies, holdSettingsReply, installSettingsReplies, releaseSettingsReply, settingsReplySnapshot, waitSettingsReply } from '../fixtures/settings-replies'

const passage = 'The bank helps local families plan for the future.'
async function panel(context: BrowserContext, extensionId: string, language: 'en' | 'zh-CN' = 'en'): Promise<Page> {
    const page = await context.newPage()
    await installSettingsReplies(page)
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: sidepanelMessages[language]['field.text'], exact: true })).toBeEnabled()
    return page
}
const original = (page: Page) => page.locator('#workbench-input')
const inline = (page: Page) => page.locator('.task-defaults-line button')
const notice = (page: Page) => page.locator('.task-defaults-line [role="status"]')
const output = (page: Page) => page.locator('.translation-result')
const readCount = async (page: Page) => (await settingsReplySnapshot(page)).counts['workbench.settings.get'] ?? 0
async function session(page: Page): Promise<WorkbenchSession | undefined> {
    return page.evaluate(async () => {
        const { id } = await chrome.windows.getCurrent(), key = `workbench.window.${id}`
        return (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined
    })
}
async function defaults(page: Page, change: { source?: string; target?: string; model?: string; pair?: { first: string; second: string }; key?: string }): Promise<void> {
    await page.evaluate(async change => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        if (change.source) settings.translation.sourceLanguage = change.source
        if (change.target) settings.translation.targetLanguage = change.target
        if (change.pair) settings.translation.autoTargets = change.pair
        const provider = settings.providers[0]!
        if (change.model) {
            if (!provider.models.some(model => model.id === change.model)) provider.models.push({ id: change.model, generationPreferences: { reasoning: { mode: 'provider-default' } } })
            provider.defaultModelId = change.model
        }
        if (change.key) provider.apiKey = change.key
        settings.revision += 1
        await chrome.storage.local.set({ settings })
    }, change)
}
async function translated(page: Page): Promise<string> {
    await original(page).fill(passage)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect(output(page).locator('.ai-markdown')).toBeVisible()
    return await output(page).textContent() ?? ''
}
async function noPermission(page: Page): Promise<void> {
    expect((await settingsReplySnapshot(page)).counts['permissions.request'] ?? 0).toBe(0)
}

test.describe('explicit sidebar defaults', () => {
    test('applies an actual Options save, preserves a result and action, and uses Worker-only model/key settings on the next run', async ({ configureProvider, context, extensionId, server, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-defaults', theme: 'light', language: 'en' })
        const page = await panel(context, extensionId)
        await choosePageSelect(page.getByLabel('From', { exact: true }), 'en')
        await openTaskOptions(page)
        await choosePageSelect(page.getByLabel('Action', { exact: true }), 'polish')
        await original(page).fill(passage)
        await page.getByRole('button', { name: 'Run action', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(output(page).locator('.ai-markdown')).toBeVisible()
        const old = await output(page).textContent(), rows = await nativePublicRows(serviceWorker)
        const writer = await context.newPage()
        await writer.goto(`chrome-extension://${extensionId}/options.html`)
        await chooseGeneralGroup(writer, 'translation')
        await choosePageSelect(writer.getByLabel('Target language', { exact: true }), 'fr')
        await writer.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(writer.locator('.save-state')).toHaveText('Saved')
        await defaults(writer, { model: 'new-default-model', key: 'sk-new-defaults' })
        await expect(notice(page)).toHaveText('Current task differs from settings')
        await expect(page.getByLabel('From', { exact: true })).toHaveAttribute('data-value', 'en')
        await expect(page.getByLabel('To', { exact: true })).toHaveAttribute('data-value', 'zh-Hans')
        await expect(page.getByLabel('Model', { exact: true })).toHaveAttribute('data-value', 'gpt-4o-mini')
        const before = await readCount(page)
        await inline(page).focus(); await page.keyboard.press('Enter')
        await expect(page.locator('.task-defaults-line')).toHaveCount(0)
        await expect(page.locator('.task-options-trigger')).toBeFocused()
        expect(await readCount(page)).toBe(before + 1)
        await expect(original(page)).toHaveValue(passage)
        await expect(output(page)).toHaveText(old ?? '')
        await expect(page.getByLabel('Action', { exact: true })).toHaveAttribute('data-value', 'polish')
        await expect(page.getByLabel('Model', { exact: true })).toHaveAttribute('data-value', 'new-default-model')
        await expect.poll(async () => (await session(page))?.draft).toMatchObject({ text: passage, sourceLanguage: 'auto', targetLanguage: 'fr', actionId: 'polish', modelId: 'new-default-model', result: '', status: 'idle', outputRenderingFormat: 'inherit' })
        await page.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(output(page)).toHaveText(old ?? '')
        await expect(page.getByLabel('To', { exact: true })).toHaveAttribute('data-value', 'zh-Hans')
        await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled()
        await page.getByRole('button', { name: 'Forward', exact: true }).click()
        await expect(output(page)).toHaveText(old ?? '')
        expect(await nativePublicRows(serviceWorker)).toEqual(rows)
        expect(server.requests).toHaveLength(1)
        await noPermission(page)
        await page.getByRole('button', { name: 'Run action', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        expect((server.requests[1]?.body as { model: string }).model).toBe('new-default-model')
        expect(server.requests[1]?.headers.authorization).toBe('Bearer sk-new-defaults')
        expect(JSON.stringify((await session(page))?.draft)).not.toContain('sk-new-defaults')
        expect(await cleanupSettingsReplies(page)).toBe(true)
    })

    for (const outcome of ['success', 'transport-failure'] as const) for (const oldFirst of [true, false]) {
        test(`newest real Worker settings finish the intent; old=${outcome}, oldFirst=${oldFirst}`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-defaults', language: 'en' })
            const page = await panel(context, extensionId)
            await original(page).fill(passage)
            await choosePageSelect(page.getByLabel('From', { exact: true }), 'en')
            const before = await readCount(page), old = await holdSettingsReply(page, 'workbench.settings.get', outcome)
            await inline(page).click()
            await waitSettingsReply(page, old)
            const latest = await holdSettingsReply(page, 'workbench.settings.get')
            await defaults(page, { source: 'fr', target: 'de', model: 'latest-model' })
            await waitSettingsReply(page, latest)
            if (oldFirst) {
                await releaseSettingsReply(page, old)
                await expect(notice(page)).toHaveText('Reading latest settings…')
                await expect(inline(page)).toBeDisabled()
                await expect(original(page)).toHaveValue(passage)
                await expect(page.getByLabel('From', { exact: true })).toHaveAttribute('data-value', 'en')
            }
            await releaseSettingsReply(page, latest)
            if (!oldFirst) await releaseSettingsReply(page, old)
            await expect(page.locator('.task-defaults-line')).toHaveCount(0)
            await expect(page.getByLabel('From', { exact: true })).toHaveAttribute('data-value', 'fr')
            await expect(page.getByLabel('To', { exact: true })).toHaveAttribute('data-value', 'de')
            await expect(page.getByLabel('Model', { exact: true })).toHaveAttribute('data-value', 'latest-model')
            await expect(page.getByRole('alert')).toHaveCount(0)
            await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled()
            expect(await readCount(page)).toBe(before + 2)
            expect(server.requests).toHaveLength(0)
            await noPermission(page)
            expect(await cleanupSettingsReplies(page)).toBe(true)
        })
    }

    test('a latest real transport failure retains the task and retries a single read after an older success', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-defaults', language: 'en' })
        const page = await panel(context, extensionId)
        await original(page).fill(passage)
        await choosePageSelect(page.getByLabel('From', { exact: true }), 'en')
        const old = await holdSettingsReply(page, 'workbench.settings.get'), before = await readCount(page)
        await inline(page).focus(); await page.keyboard.press('Space')
        await waitSettingsReply(page, old)
        const failed = await holdSettingsReply(page, 'workbench.settings.get', 'transport-failure')
        await defaults(page, { target: 'fr' })
        await waitSettingsReply(page, failed)
        await releaseSettingsReply(page, failed)
        await expect(page.getByRole('alert')).toHaveCount(1)
        await expect(page.getByRole('alert')).toContainText('Could not read settings')
        await expect(inline(page)).toHaveText('Retry applying')
        await expect(inline(page)).toBeFocused()
        await expect(original(page)).toHaveValue(passage)
        await expect(page.getByLabel('To', { exact: true })).toHaveAttribute('data-value', 'zh-Hans')
        await releaseSettingsReply(page, old)
        await expect(inline(page)).toHaveText('Retry applying')
        await inline(page).click()
        await expect(page.locator('.task-defaults-line')).toHaveCount(0)
        await expect(page.getByRole('alert')).toHaveCount(0)
        expect(await readCount(page)).toBe(before + 3)
        expect(server.requests).toHaveLength(0)
        await noPermission(page)
        expect(await cleanupSettingsReplies(page)).toBe(true)
    })

    for (const kind of ['edit', 'start', 'back', 'view', 'handoff'] as const) {
        test(`a held native application cannot overwrite ${kind}`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: kind === 'start' ? 'sk-ok' : 'sk-defaults', language: 'en' })
            const page = await panel(context, extensionId)
            if (kind === 'back') await translated(page)
            await original(page).fill('An unrun editable draft.')
            await choosePageSelect(page.getByLabel('From', { exact: true }), 'en')
            const held = await holdSettingsReply(page, 'workbench.settings.get')
            await inline(page).click()
            await waitSettingsReply(page, held)
            if (kind === 'edit') await original(page).fill('Edited during the read.')
            if (kind === 'start') {
                server.holdNextStream()
                await page.getByRole('button', { name: 'Translate', exact: true }).click()
                await expect(output(page)).toContainText('敏捷')
            }
            if (kind === 'back') await page.getByRole('button', { name: 'Back', exact: true }).click()
            if (kind === 'view') await page.getByRole('button', { name: 'History', exact: true }).click()
            if (kind === 'handoff') {
                const snapshot: WorkbenchSnapshot = { text: 'Incoming native task.', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'e2e', modelId: 'gpt-4o-mini', actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }
                // Trusted inbound preparation, followed by the actual Worker consume into this one panel.
                await page.evaluate(async snapshot => {
                    const { id } = await chrome.windows.getCurrent(), key = `workbench.window.${id}`
                    const current = (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined
                    await chrome.storage.session.set({ [key]: { ...current, schemaVersion: 2, pending: { id: 'test-incoming', createdAt: Date.now(), snapshot } } })
                }, snapshot)
                await expect(original(page)).toHaveValue(snapshot.text)
                expect((await settingsReplySnapshot(page)).consumedIds).toEqual(['test-incoming'])
            }
            const before = kind === 'view' ? undefined : await original(page).inputValue()
            const selection = kind === 'view' ? ['en', 'zh-Hans', 'gpt-4o-mini'] : await Promise.all(['From', 'To', 'Model'].map(label => page.getByLabel(label, { exact: true }).getAttribute('data-value')))
            await releaseSettingsReply(page, held)
            if (kind === 'view') await page.getByRole('button', { name: 'Translate workspace', exact: true }).click()
            await expect(original(page)).toHaveValue(before ?? 'An unrun editable draft.')
            for (const [index, label] of ['From', 'To', 'Model'].entries()) await expect(page.getByLabel(label, { exact: true })).toHaveAttribute('data-value', selection[index]!)
            await expect(notice(page).filter({ hasText: /^Applied defaults from settings\.$/ })).toHaveCount(0)
            if (kind === 'start') {
                await expect(page.locator('main')).toHaveAttribute('data-status', 'streaming')
                expect(server.requests[0]?.aborted).toBe(false)
                await page.getByRole('button', { name: 'Stop', exact: true }).click()
            }
            expect(server.requests).toHaveLength(kind === 'start' || kind === 'back' ? 1 : 0)
            expect(await cleanupSettingsReplies(page)).toBe(true)
        })
    }

    for (const terminal of ['stopped', 'failed'] as const) {
        test(`keeps a ${terminal} fragment in memory and reopens only the applied draft`, async ({ configureProvider, context, extensionId, server, serviceWorker }) => {
            await configureProvider({ apiKey: terminal === 'stopped' ? 'sk-ok' : 'sk-cut', language: 'en' })
            let page = await panel(context, extensionId)
            await original(page).fill(passage)
            if (terminal === 'stopped') server.holdNextStream()
            await page.getByRole('button', { name: 'Translate', exact: true }).click()
            await expect(output(page)).toContainText('敏捷')
            if (terminal === 'stopped') await page.getByRole('button', { name: 'Stop', exact: true }).click()
            await expect(page.locator('main')).toHaveAttribute('data-status', terminal === 'stopped' ? 'cancelled' : 'failed')
            const old = await output(page).textContent()
            // A failed/stopped request has not opened the database; only the Worker initializes it.
            const initialized = await page.evaluate(async () => {
                const history: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
                const vocabulary: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
                return [history, vocabulary]
            })
            expect(initialized).toMatchObject([{ type: 'history.page' }, { type: 'vocabulary.page' }])
            const rows = await nativePublicRows(serviceWorker)
            await defaults(page, { target: 'auto', pair: { first: 'ja', second: 'en' }, model: 'partial-model' })
            await expect(notice(page)).toHaveText('Current task differs from settings')
            await inline(page).click()
            await expect(output(page)).toHaveText(old ?? '')
            await expect(page.getByText('Showing the previous result. Run your edited draft to update it.', { exact: true })).toBeVisible()
            await expect.poll(async () => (await session(page))?.draft).toMatchObject({ targetLanguage: 'auto', autoTargets: { first: 'ja', second: 'en' }, modelId: 'partial-model', result: '', status: 'idle' })
            await page.getByRole('button', { name: 'Back', exact: true }).click()
            await expect(output(page)).toHaveText(old ?? '')
            await expect(page.getByLabel('To', { exact: true })).toHaveAttribute('data-value', 'zh-Hans')
            await page.getByRole('button', { name: 'Forward', exact: true }).click()
            expect(await nativePublicRows(serviceWorker)).toEqual(rows)
            expect(server.requests).toHaveLength(1)
            await page.close()
            page = await panel(context, extensionId)
            await expect(original(page)).toHaveValue(passage)
            await expect(page.getByLabel('Model', { exact: true })).toHaveAttribute('data-value', 'partial-model')
            await expect(page.getByLabel('To', { exact: true })).toHaveAttribute('data-value', 'auto')
            await expect(page.locator('main')).toHaveAttribute('data-status', 'idle')
            await expect(output(page)).toHaveCount(0)
            expect(server.requests).toHaveLength(1)
            expect(await cleanupSettingsReplies(page)).toBe(true)
        })
    }

    for (const language of ['en', 'zh-CN'] as const) for (const theme of ['light', 'dark'] as const) for (const fontSize of ['default', 'large'] as const) {
        test(`320px ${language}/${theme}/${fontSize}: controls wrap, remain reachable and keep keyboard focus`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-defaults', model: 'a-long-default-model-name-that-keeps-the-task-summary-readable-without-truncating-apply-controls', language, theme, fontSize })
            const page = await panel(context, extensionId, language), text = sidepanelMessages[language]
            await page.setViewportSize({ width: 320, height: 640 })
            await original(page).fill(passage)
            await choosePageSelect(page.getByLabel(text['field.from'], { exact: true }), 'en')
            await expect(notice(page)).toHaveText(text['task.defaults.different'])
            await inline(page).scrollIntoViewIfNeeded()
            const bounds = await page.locator('.workspace-source').boundingBox(), apply = await inline(page).boundingBox()
            expect(bounds).not.toBeNull(); expect(apply).not.toBeNull()
            expect(apply!.x).toBeGreaterThanOrEqual(bounds!.x)
            expect(apply!.x + apply!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width)
            expect(apply!.y).toBeGreaterThanOrEqual(bounds!.y)
            expect(apply!.y + apply!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height)
            await openTaskOptions(page)
            const options = page.locator('.panel-popover')
            await expect(page.locator('.task-defaults-option')).toHaveCount(0)
            await expect(options.getByText(text['task.defaults.current'], { exact: true })).toHaveCount(0)
            if (fontSize === 'large') expect(await page.locator('.workbench').evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize))).toBe(16.25)
            await page.getByLabel(text['field.model'], { exact: true }).focus(); await page.keyboard.press('Tab')
            await expect(page.getByRole('button', { name: text['task.manageProviders'], exact: true })).toBeFocused()
            await page.keyboard.press('Escape')
            await expect(page.locator('.task-options-trigger')).toBeFocused()
            await inline(page).focus()
            expect(await inline(page).evaluate((element, expected) => {
                const ids = (element.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
                return ids.length === 1 && ids.every(id => document.getElementById(id)?.textContent === expected)
            }, text['task.defaults.different'])).toBe(true)
            await page.keyboard.press('Enter')
            await expect(page.locator('.task-defaults-line')).toHaveCount(0)
            await expect(page.locator('.task-options-trigger')).toBeFocused()
            await choosePageSelect(page.getByLabel(text['field.from'], { exact: true }), 'en')
            await inline(page).focus(); await page.keyboard.press('Space')
            await expect(page.locator('.task-defaults-line')).toHaveCount(0)
            await expect(page.locator('.task-options-trigger')).toBeFocused()
            expect(server.requests).toHaveLength(0)
            await noPermission(page)
            await info.attach('narrow-defaults', { body: await page.screenshot(), contentType: 'image/png' })
            expect(await cleanupSettingsReplies(page)).toBe(true)
        })
    }

    test('saves an applied draft at the controlled 250ms boundary and keeps a completed result only in memory', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-defaults', language: 'en' })
        const page = await panel(context, extensionId)
        await choosePageSelect(page.getByLabel('From', { exact: true }), 'en')
        const old = await translated(page)
        await expect.poll(async () => (await session(page))?.draft?.status).toBe('completed')
        await defaults(page, { source: 'fr', target: 'de' })
        await expect(notice(page)).toHaveText('Current task differs from settings')
        const clock = await timerClock(page, extensionId, { delays: [250] })
        const before = (await settingsReplySnapshot(page)).counts['workbench.session.save'] ?? 0
        await inline(page).click()
        await expect(page.locator('.task-defaults-line')).toHaveCount(0)
        await clock.runFor(249)
        expect((await settingsReplySnapshot(page)).counts['workbench.session.save'] ?? 0).toBe(before)
        expect((await session(page))?.draft?.status).toBe('completed')
        await clock.runFor(1)
        await expect.poll(async () => (await session(page))?.draft).toMatchObject({ sourceLanguage: 'fr', targetLanguage: 'de', text: passage, result: '', status: 'idle', outputRenderingFormat: 'inherit' })
        expect((await settingsReplySnapshot(page)).counts['workbench.session.save'] ?? 0).toBe(before + 1)
        await clock.dispose()
        await expect(output(page)).toHaveText(old)
        expect(server.requests).toHaveLength(1)
        expect(await cleanupSettingsReplies(page)).toBe(true)
    })
})
