import type { StoredSync } from '@limid/contracts/sync'
import type { BrowserContext, Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expectAccessible } from '../fixtures/accessibility'
import { agreeOnInstall } from '../fixtures/consent'
import { nativePublicRows, openBackup, seedNative } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker } from '../fixtures/extension'
import { inFreshProfile, openProfile } from '../fixtures/history-identity'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { changeTheme, connect, due, runNow, settingsOf, stored, sync, syncSegment, test, type WebdavServer } from '../fixtures/webdav-server'

/** Real Chrome alarms start the sync; the side panel says when it needs the user. */
const DAY = 24 * 60 * 60_000
const planned = (page: Page) => page.evaluate(async () => (await chrome.alarms.getAll()).map(({ name, scheduledTime }) => ({ name, minutes: (scheduledTime - Date.now()) / 60_000 })))
const plan = (page: Page, minutes: number, name = 'sync') => expect.poll(() => planned(page)).toEqual([{ name, minutes: expect.closeTo(minutes, 0) }])
/** Status of every answer since the last call. */
function answers(webdav: WebdavServer): { take: () => string[] } {
    const seen: string[] = [], handle = webdav.dav.handle.bind(webdav.dav)
    webdav.dav.handle = async (request) => {
        const reply = await handle(request)
        seen.push(`${request.method} ${request.path.split('/').at(-1)} ${reply.status}`)
        return reply
    }
    return { take: () => seen.splice(0) }
}
async function openPanel(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeVisible()
    return page
}
const notice = (page: Page) => page.locator('.backup-reminder')
const forgetWord = (page: Page, id: string) => page.evaluate((id) => chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.forget', id }), id)

test.describe('automatic sync', () => {
    test('brings a change to another device by alarms alone, and transfers nothing while nothing changed', async ({ configureProvider, context, extensionId, serviceWorker, webdav }) => {
        test.setTimeout(90_000)
        await configureProvider({ apiKey: 'sk-ok' })
        const first = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { vocabulary: 4 })
        await connect(first, webdav)
        await plan(first, 30)
        await inFreshProfile(async (otherContext, otherId, otherWorker) => {
            const second = await openBackup(otherContext, otherId)
            await connect(second, webdav)
            await plan(second, 30)
            const seen = answers(webdav)
            await runNow(second)
            expect(seen.take()).toEqual(['GET settings.json 304', 'GET vocabulary.json 304'])

            await changeTheme(first, 'dark')
            await plan(first, 1)
            await forgetWord(first, 'seed-v0')
            await runNow(first)
            expect(seen.take()).toEqual(['GET settings.json 200', 'PUT settings.json 204', 'GET vocabulary.json 200', 'PUT vocabulary.json 204'])
            await plan(first, 30)
            await runNow(second)
            expect(seen.take()).toEqual(['GET settings.json 200', 'GET vocabulary.json 200'])
            expect((await settingsOf(second)).appearance.theme).toBe('dark')
            expect((await nativePublicRows(otherWorker)).vocabulary).toEqual((await nativePublicRows(serviceWorker)).vocabulary)
            // Its own writes ask for one more run, which finds nothing to do.
            await plan(second, 1)
            await runNow(second)
            await plan(second, 30)
            await runNow(first)
            expect(seen.take()).toEqual(['GET settings.json 304', 'GET vocabulary.json 304', 'GET settings.json 304', 'GET vocabulary.json 304'])
            // A check by hand does not rely on that.
            await sync(first)
            expect(seen.take()).toEqual(['GET settings.json 200', 'GET vocabulary.json 200'])
        })
        await syncSegment(first).getByRole('button', { name: 'Disconnect', exact: true }).click()
        await syncSegment(first).getByRole('button', { name: 'Disconnect now', exact: true }).click()
        await expect.poll(() => planned(first)).toEqual([])
        await changeTheme(first, 'light')
        expect(await planned(first)).toEqual([])
    })

    test('wakes a stopped worker, and waits longer while the server refuses', async ({ configureProvider, context, extensionId, serviceWorker, webdav }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openBackup(context, extensionId)
        await connect(page, webdav)
        // A page of the extension without a connection to the worker.
        await page.goto(`chrome-extension://${extensionId}/manifest.json`)
        await stopExtensionWorker(context, serviceWorker, page)
        await runNow(page)
        await expectFreshWorker(context, serviceWorker)

        webdav.dav.before = () => ({ status: 401 })
        await due(page)
        await plan(page, 30, 'sync-retry')
        await due(page, 'sync-retry')
        await plan(page, 60, 'sync-retry')
        expect(await stored(page)).toMatchObject({ failures: 2, error: { reason: 'sync-auth' } })
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        await changeTheme(page, 'dark')
        await plan(page, 60, 'sync-retry')
        webdav.dav.before = undefined
        await runNow(page, 'sync-retry')
        await plan(page, 30)
        expect(webdav.dav.json('settings.json')).toMatchObject({ settings: { appearance: { theme: 'dark' } } })
    })

    test('stops when the user withdraws the agreement, and goes on after a new one', async ({ configureProvider, context, extensionId, webdav }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openBackup(context, extensionId)
        await connect(page, webdav)
        await plan(page, 30)
        const seen = answers(webdav)
        await openGeneralGroup(page, 'privacy')
        await page.getByRole('button', { name: 'Withdraw', exact: true }).click()
        await page.getByRole('button', { name: 'Withdraw now', exact: true }).click()
        // An alarm that was set before still rings once, and is not set again.
        await due(page)
        await expect.poll(() => planned(page)).toEqual([])
        expect(seen.take()).toEqual([])
        await page.getByRole('button', { name: 'Agree and start', exact: true }).click()
        await plan(page, 1)
        await runNow(page)
        // There are no words, so the server has no file of them.
        expect(seen.take()).toEqual(['GET settings.json 304', 'GET vocabulary.json 404'])
    })

    test('goes on after the browser was closed', async ({ webdav }) => {
        const profile = mkdtempSync(join(tmpdir(), 'limid-e2e-'))
        if (!basename(profile).startsWith('limid-e2e-')) throw new Error('Unexpected profile path')
        let context: BrowserContext | undefined
        const open = async (): Promise<Page> => {
            context = await openProfile(profile)
            const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
            // Every start with --load-extension counts as an install and opens Options, which would interrupt opening it here.
            await agreeOnInstall(context)
            return openBackup(context, worker.url().split('/')[2]!)
        }
        try {
            const first = await open()
            await connect(first, webdav)
            await plan(first, 30)
            await context!.close()
            const second = await open()
            await plan(second, 1)
            await runNow(second)
            await plan(second, 30)
        } finally {
            await context?.close()
            rmSync(profile, { recursive: true, force: true })
        }
    })

    test('asks for the user in the side panel, one notice at a time', async ({ configureProvider, context, extensionId, serviceWorker, webdav }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 30, vocabulary: 20, future: true })
        const panel = await openPanel(context, extensionId)
        const backedUpAt = Date.now() - 42 * DAY
        await panel.evaluate((backedUpAt) => chrome.storage.local.set({ backupReminder: { version: 1, backedUpAt } }), backedUpAt)
        await expect(notice(panel)).toContainText('35 words and starred entries are not backed up yet.')
        // The cloud has a copy now.
        await connect(options, webdav, { history: true })
        await expect(notice(panel)).toHaveCount(0)

        await syncSegment(options).getByRole('checkbox', { name: 'Vocabulary', exact: true }).uncheck()
        await expect(notice(panel)).toContainText('20 words and starred entries are not backed up yet.')
        const cloud = webdav.dav.json('settings.json') as { settings: { appearance: object } }
        webdav.dav.put('settings.json', { ...cloud, settings: { ...cloud.settings, appearance: { ...cloud.settings.appearance, theme: 'light' } } })
        await changeTheme(options, 'dark')
        await due(options)
        await expect(notice(panel)).toHaveText(/^Two devices changed the same settings\. Choose which version to keep\./)
        await options.goto('about:blank')
        await notice(panel).getByRole('button', { name: 'Open sync settings', exact: true }).click()
        await expect.poll(() => context.pages().some((page) => page.url().endsWith('/options.html'))).toBe(true)
        const settings = context.pages().find((page) => page.url().endsWith('/options.html'))!
        const conflict = syncSegment(settings).locator('[data-sync-conflict]')
        await expect(conflict).toBeInViewport()
        await conflict.getByRole('button', { name: 'Use the server’s', exact: true }).click()
        await expect(notice(panel)).toContainText('20 words and starred entries are not backed up yet.')

        webdav.dav.before = () => ({ status: 503 })
        await due(settings)
        await expect.poll(async () => (await stored(settings))?.failures).toBe(1)
        await expect(notice(panel)).toContainText('not backed up yet')
        const yesterday = await panel.evaluate(async (time) => {
            const { sync } = await chrome.storage.local.get<{ sync: StoredSync }>('sync')
            await chrome.storage.local.set({ sync: { ...sync, syncedAt: time, failingSince: time + 1 } })
            return new Date(time).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })
        }, Date.now() - DAY - 60_000)
        await expect(notice(panel).locator('p')).toHaveText(`Sync has a problem. It last succeeded on ${yesterday}.`)
        await notice(panel).getByRole('button', { name: 'Remind me tomorrow', exact: true }).press('Enter')
        await expect(notice(panel)).toContainText('20 words and starred entries are not backed up yet.')
        expect(await panel.evaluate(async () => (await chrome.storage.local.get<{ backupReminder: object }>('backupReminder')).backupReminder)).toEqual({ version: 1, backedUpAt, syncSnoozedUntil: expect.any(Number) })
        await panel.reload()
        await expect(notice(panel)).toContainText('not backed up yet')
    })

    for (const [locale, theme, width, fontSize] of [['en', 'light', 400, undefined], ['zh-CN', 'dark', 400, undefined], ['zh-CN', 'light', 320, 'large']] as const) {
        test(`keeps the notices and the task readable (${locale}, ${theme}, ${width}px)`, async ({ configureProvider, context, extensionId, webdav }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: locale, theme, ...(fontSize ? { fontSize } : {}) })
            const options = await openBackup(context, extensionId, locale)
            await connect(options, webdav, { locale })
            await syncSegment(options).evaluate((element) => { element.scrollIntoView({ block: 'center' }) })
            await options.screenshot({ path: info.outputPath('options.png') })
            const panel = await openPanel(context, extensionId)
            await panel.setViewportSize({ width, height: 640 })
            const show = (outcome: object) => panel.evaluate(async (outcome) => {
                const { sync } = await chrome.storage.local.get<{ sync: StoredSync }>('sync')
                await chrome.storage.local.set({ sync: { ...sync, ...outcome } })
            }, outcome)
            const past = Date.now() - 3 * DAY
            for (const [state, outcome, text] of [
                ['conflict', { results: { settings: { status: 'conflict', parts: ['history'], first: false } } }, locale === 'en' ? 'Two devices changed' : '两台设备改了相同的设置，请选择保留哪一份。'],
                ['failed', { results: {}, syncedAt: past, failingSince: past, error: { code: 'AUTH_INVALID', message: 'x', retryable: false, reason: 'sync-auth' } }, locale === 'en' ? 'It last succeeded on' : '跨设备同步出现问题，最近一次成功是'],
            ] as const) {
                await show(outcome)
                await expect(notice(panel)).toContainText(text)
                for (const button of await notice(panel).getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 })
                await expect(panel.locator('#workbench-input')).toBeInViewport({ ratio: 1 })
                expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
                await panel.screenshot({ path: info.outputPath(`panel-${state}.png`) })
                await expectAccessible(panel, info, { surface: 'sidepanel', locale, theme, state: `sync-${state}` })
            }
        })
    }
})
