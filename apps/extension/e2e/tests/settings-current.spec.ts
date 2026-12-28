import { chooseBackupFile } from '../fixtures/page-controls'
import { openGeneralGroup } from '../fixtures/options-navigation'
import type { Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, expectFreshWorker, stopExtensionWorker, test, type ConfigureProviderOptions } from '../fixtures/extension'
import { NUL_A } from '../fixtures/history-identity-data'
import { LEARNING_WORDS } from '../fixtures/vocabulary-export-data'

const defaults: Settings = {
    schemaVersion: 3, revision: 0, providers: [],
    actions: [{ outputRenderingFormat: 'inherit' as const, id: 'translate', kind: 'translate', name: 'Translate', overrides: [] }, { outputRenderingFormat: 'inherit' as const, id: 'polish', kind: 'polish', name: 'Polish', overrides: [] },
        { outputRenderingFormat: 'inherit' as const, id: 'summarize', kind: 'summarize', name: 'Summarize', overrides: [] }, { outputRenderingFormat: 'inherit' as const, id: 'analyze', kind: 'analyze', name: 'Analyze', overrides: [] },
        { outputRenderingFormat: 'inherit', id: 'big-bang', kind: 'big-bang', name: 'Big Bang', overrides: [] }, { outputRenderingFormat: 'inherit', id: 'make-sentences', kind: 'make-sentences', name: 'Make Sentences', overrides: [] }],
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'auto' },
    history: { enabled: true, maxItems: 1000 }, speech: { rate: 1, voices: [] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
    vocabulary: { dictionaryMode: true, autoCollect: false, highlight: false },
    sites: { excluded: [], included: [], mode: 'exclude', paused: false, overrides: [] },
    appearance: { theme: 'system', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null }, selection: { inputControls: true, autoOpen: false },
    quickCard: { layout: 'standard', startPinned: false, placement: 'selection' }, ocr: { language: 'zh-Hans+en' },
}
async function openOptions(context: BrowserContext, extensionId: string) {
    const page = await context.newPage()
    await page.goto('chrome-extension://' + extensionId + '/options.html')
    return page
}
const stored = (page: Page): Promise<Settings | undefined> => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings | undefined)
const management = (page: Page, request: unknown): Promise<unknown> => page.evaluate(async request => await chrome.runtime.sendMessage(request) as unknown, request)
const envelope = { format: 'limid-backup', formatVersion: 2, exportedAt: '2026-11-14T12:00:00.000Z', appVersion: '0.1.0', includesApiKeys: false,
    history: [NUL_A], vocabulary: LEARNING_WORDS.slice(0, 1) }
async function choose(page: Page, file: unknown) {
    await chooseBackupFile(page.locator('input[type="file"]'), { name: 'current-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
}
async function retained(page: Page) {
    return page.evaluate(async () => {
        const opening = indexedDB.open('limid', 3)
        opening.onupgradeneeded = () => opening.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Database open failed')) })
        try {
            const tx = db.transaction(['history', 'vocabulary'], 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Snapshot read aborted')) })
            const rows = (name: string) => new Promise<unknown[]>((resolve, reject) => {
                const request = tx.objectStore(name).getAll()
                request.onsuccess = () => resolve(request.result as unknown[])
                request.onerror = () => reject(request.error ?? new Error('Snapshot read failed'))
            })
            const [history, vocabulary] = await Promise.all([rows('history'), rows('vocabulary')])
            await done
            const session = await chrome.storage.session.get(null)
            // Refused requests are noted for the "About" page; everything else has to stay as it was.
            delete session.diagnostics
            return { history, vocabulary, local: await chrome.storage.local.get(null), session }
        } finally { db.close() }
    })
}

test.describe('current Settings', () => {
    test('initializes only an absent key, saves complete current fields, and reopens after the native Worker stops', async ({ context, extensionId, serviceWorker }) => {
        const page = await openOptions(context, extensionId)
        await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
        expect(await stored(page)).toBeUndefined()
        expect(await management(page, { version: 1, type: 'management.settings.get' })).toEqual({ version: 1, type: 'management.settings', payload: defaults })
        expect(await stored(page)).toBeUndefined()
        await openGeneralGroup(page, 'appearance')
        await page.getByRole('radio', { name: /^Dark/ }).click()
        expect(await stored(page)).toBeUndefined()
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
        const expected = { ...defaults, revision: 1, appearance: { theme: 'dark', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null } }
        expect(await stored(page)).toEqual(expected)
        await page.reload()
        await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
        await stopExtensionWorker(context, serviceWorker, page)
        const response = await management(page, { version: 1, type: 'management.settings.get' })
        await expectFreshWorker(context, serviceWorker)
        expect(response).toEqual({ version: 1, type: 'management.settings', payload: expected })
        expect(await stored(page)).toEqual(expected)
    })

    test('stores complete ordinary fixture groups for omitted, partial and explicit false parameters', async ({ configureProvider, context, extensionId }) => {
        const cases: ConfigureProviderOptions[] = [
            { apiKey: 'sk-test-fixture' }, { apiKey: 'sk-test-fixture', language: 'en', autoOpen: true, quickCard: { startPinned: true } },
            { apiKey: 'sk-test-fixture', theme: 'dark', excludedSites: [], inputControls: false, autoOpen: false, quickCard: { layout: 'compact', startPinned: false, placement: 'remembered' } },
        ]
        for (const options of cases) {
            await configureProvider(options)
            const page = await openOptions(context, extensionId)
            const raw = await stored(page)
            if (!raw) throw new Error('Missing ordinary Settings fixture')
            expect({ history: raw.history, speech: raw.speech, rendering: raw.rendering, vocabulary: raw.vocabulary }).toEqual({
                history: defaults.history, speech: defaults.speech, rendering: defaults.rendering, vocabulary: defaults.vocabulary,
            })
            expect(raw.sites).toEqual({ ...defaults.sites, excluded: options.excludedSites ?? [] })
            expect(raw.appearance).toEqual({ theme: options.theme ?? 'system', language: options.language ?? 'auto', fontSize: 'default', density: 'comfortable', accentColor: null })
            expect(raw.selection).toEqual({ inputControls: options.inputControls ?? true, autoOpen: options.autoOpen ?? false })
            expect(raw.quickCard).toEqual({ layout: options.quickCard?.layout ?? 'standard', startPinned: options.quickCard?.startPinned ?? false, placement: options.quickCard?.placement ?? 'selection' })
            expect(await management(page, { version: 1, type: 'management.settings.get' })).toEqual({ version: 1, type: 'management.settings', payload: raw })
            await page.close()
        }
    })

    test('keeps a single transport failure distinct from unreadable storage and offers no Reset', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-test-transport' })
        const page = await context.newPage()
        await page.addInitScript(() => {
            const send = chrome.runtime.sendMessage.bind(chrome.runtime)
            Object.defineProperty(chrome.runtime, 'sendMessage', { configurable: true, value: async (message: unknown): Promise<unknown> => {
                if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'management.settings.get') throw new Error('Synthetic transport unavailable')
                return await send(message) as unknown
            } })
        })
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await expect(page.getByRole('alert')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Reset all settings', exact: true })).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toHaveCount(0)
        const original = await stored(page)
        const recovered = await openOptions(context, extensionId)
        await expect(recovered.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
        expect(await stored(recovered)).toEqual(original)
        expect(await management(recovered, { version: 1, type: 'management.settings.get' })).toEqual({ version: 1, type: 'management.settings', payload: original })
    })

    test('rejects stale revisions from two Options and saves a manually reread complete value', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-test-conflict' })
        const first = await openOptions(context, extensionId)
        const second = await openOptions(context, extensionId)
        const original = await stored(first)
        if (!original) throw new Error('Missing current Settings')
        const winning = { ...original, appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }
        expect(await management(first, { version: 1, type: 'management.settings.save', payload: winning })).toEqual({ version: 1, type: 'management.settings', payload: { ...winning, revision: 1 } })
        expect(await management(second, { version: 1, type: 'management.settings.save', payload: { ...original, history: { enabled: false, maxItems: 100 } } })).toEqual({ version: 1, type: 'management.conflict' })
        const latest = await stored(second)
        expect(latest).toEqual({ ...winning, revision: 1 })
        expect(await management(second, { version: 1, type: 'management.settings.get' })).toEqual({ version: 1, type: 'management.settings', payload: latest })
        expect(await management(second, { version: 1, type: 'management.settings.save', payload: latest })).toEqual({ version: 1, type: 'management.settings', payload: { ...winning, revision: 2 } })
    })
})

const variants = [
    { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 1024, corrupt: 'group' },
    { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 320, corrupt: 'nested' },
    { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 320, corrupt: 'null' },
    { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 1024, corrupt: 'group' },
] as const
const labels = {
    en: { general: 'General', data: 'Backup & sync', reset: 'Reset all settings', now: 'Reset now', keep: 'Keep', add: 'Add provider', import: 'Import', importNow: 'Import now',
        retained: 'Your stored data has been retained.', unreadable: 'Stored settings could not be read.', invalid: 'The backup file could not be read. It may be damaged.' },
    'zh-CN': { general: '常规', data: '备份与同步', reset: '重置全部设置', now: '立即重置', keep: '保留', add: '添加提供方', import: '导入', importNow: '立即导入',
        retained: '你保存的数据已保留。', unreadable: '无法读取已保存的设置。', invalid: '无法读取备份文件，它可能已损坏。' },
}
for (const variant of variants) {
    test.describe('native ' + variant.language + '/' + variant.theme + '/' + String(variant.width), () => {
        test.use({ locale: variant.language, colorScheme: variant.theme })
        test('retains unreadable Settings, Keep and remove-only Reset, rejects mixed bad files and records two images', async ({ configureProvider, context, extensionId, server }) => {
            const text = labels[variant.language]
            await configureProvider({ apiKey: 'sk-test-native', language: variant.language, theme: variant.theme })
            const setup = await openOptions(context, extensionId)
            await openGeneralGroup(setup, 'data')
            await choose(setup, envelope)
            await expect(setup.locator('[data-backup-summary]')).toBeVisible()
            await setup.locator('[data-backup-summary]').getByRole('button', { name: text.import, exact: true }).click()
            await setup.locator('[data-backup-summary]').getByRole('button', { name: text.importNow, exact: true }).click()
            await expect(setup.locator('[data-backup-results]')).toBeVisible()
            await expect(setup.locator('[data-backup-results] [role="alert"]')).toHaveCount(0)
            const panel = await context.newPage()
            await panel.goto('chrome-extension://' + extensionId + '/sidepanel.html')
            await panel.locator('textarea').first().fill('retained current draft')
            await expect.poll(async () => setup.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)).includes('retained current draft'))).toBe(true)
            await panel.close()
            await setup.evaluate(async () => chrome.storage.local.set({
                quickCardPosition: { version: 1, x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 16 } },
                capabilityCatalog: { schemaVersion: 1, source: 'models.dev', fetchedAt: '2026-11-14T12:00:00.000Z',
                    catalog: { schemaVersion: 1, publishedAt: '2026-11-14T12:00:00.000Z', entries: [{ schemaVersion: 1, modelPattern: 'test-proxy-model', protocol: 'openai-chat',
                        reasoning: { kind: 'toggle', canDisable: true }, temperature: { supported: false }, parameterStyle: 'compat.thinking-type' }] } },
            }))
            const original = await stored(setup)
            if (!original) throw new Error('Missing current settings')
            const malformed: Record<string, unknown> = structuredClone(original)
            if (variant.corrupt === 'group') delete malformed.history
            else if (variant.corrupt === 'nested') delete (malformed.sites as Record<string, unknown>).included
            const raw = variant.corrupt === 'null' ? null : malformed
            await setup.evaluate(async raw => chrome.storage.local.set({ settings: raw }), raw)
            const page = await openOptions(context, extensionId)
            await page.setViewportSize({ width: variant.width, height: 800 })
            await page.emulateMedia({ colorScheme: variant.theme })
            const nativeLanguage = await page.evaluate(() => chrome.i18n.getUILanguage())
            expect(nativeLanguage.toLowerCase().startsWith(variant.language === 'en' ? 'en' : 'zh')).toBe(true)
            await expect(page.getByRole('alert')).toContainText(text.retained)
            await expect(page.getByRole('alert')).toContainText(text.unreadable)
            await expect(page.getByRole('button', { name: text.add, exact: true })).toHaveCount(0)
            const before = await retained(page)
            expect(await management(page, { version: 1, type: 'management.settings.save', payload: original })).toMatchObject({ type: 'error', payload: { error: { reason: 'settings-unreadable' } } })
            await page.getByRole('button', { name: text.reset, exact: true }).focus()
            await page.keyboard.press('Enter')
            await expect(page.getByRole('button', { name: text.keep, exact: true })).toBeVisible()
            const directory = resolve(import.meta.dirname, '../../../../.output/e2e/settings-current/screenshots')
            mkdirSync(directory, { recursive: true })
            const records: unknown[] = []
            const capture = async (state: string) => {
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
                const alert = state === 'import-failed' ? page.locator('[data-backup-segment="import"]').getByRole('alert') : page.getByRole('alert')
                const bounds = await alert.boundingBox()
                if (!bounds) throw new Error('Screenshot error region is missing')
                expect(bounds.y).toBeGreaterThanOrEqual(0)
                expect(bounds.y + bounds.height).toBeLessThanOrEqual(800)
                const name = state + '-' + variant.language + '-' + variant.theme + '-' + String(variant.width) + '.png'
                const path = join(directory, name)
                await page.screenshot({ path, animations: 'disabled' })
                const bytes = readFileSync(path)
                records.push({ path, state, locale: variant.language, browserUiLanguage: nativeLanguage, theme: variant.theme, width: variant.width, height: 800,
                    bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), errorBounds: bounds,
                    focusedTag: await page.evaluate(() => document.activeElement?.tagName), bodyBackground: await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor) })
            }
            await capture('settings-unreadable')
            await page.getByRole('button', { name: text.keep, exact: true }).click()
            expect(await retained(page)).toEqual(before)
            await page.getByRole('button', { name: text.reset, exact: true }).click()
            await page.getByRole('button', { name: text.now, exact: true }).click()
            await expect(page.getByRole('button', { name: text.add, exact: true })).toBeVisible()
            expect(await retained(page)).toEqual({ ...before, local: Object.fromEntries(Object.entries(before.local).filter(([key]) => key !== 'settings')) })
            expect(await management(page, { version: 1, type: 'management.settings.get' })).toEqual({ version: 1, type: 'management.settings', payload: defaults })
            expect(await management(page, { version: 1, type: 'management.settings.save', payload: { ...original, revision: 0 } })).toEqual({ version: 1, type: 'management.settings', payload: { ...original, revision: 1 } })
            await openGeneralGroup(page, 'data')
            const source = await retained(page)
            for (const kind of ['group', 'nested', 'null']) {
                const settings: Record<string, unknown> = structuredClone(original)
                if (kind === 'group') delete settings.history
                if (kind === 'nested') delete (settings.sites as Record<string, unknown>).included
                await choose(page, { ...envelope, settings: kind === 'null' ? null : settings })
                await expect(page.locator('[data-backup-segment="import"]').getByRole('alert')).toHaveText(text.invalid)
                await expect(page.locator('[data-backup-summary]')).toHaveCount(0)
                expect(await retained(page)).toEqual(source)
            }
            await page.locator('[data-backup-segment="import"]').evaluate(element => element.scrollIntoView({ block: 'start' }))
            await page.locator('input[type="file"]').evaluate(element => (element as HTMLInputElement).focus({ preventScroll: true }))
            await capture('import-failed')
            await choose(page, envelope)
            await expect(page.locator('[data-backup-summary]')).toBeVisible()
            expect(await retained(page)).toEqual(source)
            expect(server.requests).toHaveLength(0)
            writeFileSync(join(directory, 'evidence-' + variant.language + '-' + variant.theme + '-' + String(variant.width) + '.json'), JSON.stringify(records, null, 2) + '\n')
        })
    })
}
