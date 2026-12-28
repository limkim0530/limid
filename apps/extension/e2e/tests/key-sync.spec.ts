import type { Settings } from '@limid/contracts'
import { backupKeysSchema, type EncryptedKeys } from '@limid/contracts/backup-keys'
import type { Locator, Page } from '@playwright/test'
import { derivePassphraseKey, openKeys, sealKeys } from '../../src/platform/crypto/sealed-keys'
import { expectAccessible } from '../fixtures/accessibility'
import { openBackup, unlockKeys } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker } from '../fixtures/extension'
import { inFreshProfile } from '../fixtures/history-identity'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { chooseBackupFile } from '../fixtures/page-controls'
import { connect, runNow, save, settingsOf, stored, sync, syncNow, syncResults, syncSegment, test, type SyncLocale, type WebdavServer } from '../fixtures/webdav-server'

/** API keys reach another device, encrypted with a passphrase. */
const FIRST = 'correct horse', SECOND = 'battery staple'
const words = {
    en: { keys: 'API keys', passphrase: 'Passphrase', again: 'Repeat passphrase', on: 'Turn on', unlock: 'Unlock', replace: 'Set a new passphrase', wrong: 'The passphrase is wrong. Enter the one you set on the other device, or set a new one.', locked: 'Enter the new passphrase to go on syncing the API keys.' },
    'zh-CN': { keys: 'API 密钥', passphrase: '口令', again: '再次输入口令', on: '开启', unlock: '解锁', replace: '重新设置口令', wrong: '口令不正确。请输入在其它设备上设置的口令，或重新设置。', locked: '需要输入新的口令才能继续同步密钥。' },
}
const keysBox = (page: Page, locale: SyncLocale = 'en'): Locator => syncSegment(page).getByRole('checkbox', { name: words[locale].keys, exact: true })
const passphraseFields = (page: Page): Locator => syncSegment(page).locator('input[type="password"]')
async function enter(page: Page, button: 'on' | 'unlock' | 'replace', passphrase: string, locale: SyncLocale = 'en'): Promise<void> {
    const segment = syncSegment(page), name = words[locale]
    await segment.getByLabel(name.passphrase, { exact: true }).fill(passphrase)
    if (button !== 'unlock') await segment.getByLabel(name.again, { exact: true }).fill(passphrase)
    await segment.getByRole('button', { name: name[button], exact: true }).click()
    await expect(syncNow(page, locale)).toBeEnabled()
}
const envelopeOf = ({ dav }: WebdavServer) => dav.json('settings.json').encryptedKeys as EncryptedKeys
async function keysOn(webdav: WebdavServer, passphrase: string): Promise<string[] | undefined> {
    const envelope = envelopeOf(webdav)
    return (await openKeys(envelope, await derivePassphraseKey(passphrase, envelope), (raw) => backupKeysSchema.parse(raw)))?.map(({ apiKey }) => apiKey)
}
/** A fresh profile has no settings before the import has written them. */
const keyOf = async (page: Page) => (await settingsOf(page) as Settings | undefined)?.providers[0]?.apiKey
async function changeKey(page: Page, apiKey: string): Promise<void> {
    await chooseSettingsDestination(page, 'providers')
    await page.getByLabel('API key', { exact: true }).fill(apiKey)
    await save(page)
    await chooseSettingsDestination(page, 'data')
}

test.describe('API key sync', () => {
    test('shares keys between two devices, also after a changed key and a changed passphrase', async ({ configureProvider, context, extensionId, webdav }) => {
        test.setTimeout(90_000)
        await configureProvider({ apiKey: 'sk-first', dialect: 'standard' })
        const first = await openBackup(context, extensionId)
        await connect(first, webdav)
        await keysBox(first).check()
        await enter(first, 'on', FIRST)
        await expect(syncResults(first)).toHaveText(['Settings: sent to the server.', 'Vocabulary: no changes.'])
        await expect(keysBox(first)).toBeFocused()
        await expect(syncSegment(first)).not.toContainText('API keys, voices')
        expect(await keysOn(webdav, FIRST)).toEqual(['sk-first'])

        await inFreshProfile(async (otherContext, otherId) => {
            const second = await openBackup(otherContext, otherId)
            await connect(second, webdav)
            await expect(syncSegment(second).locator('.notice')).toHaveText('Enter the API keys of E2E provider under Providers to use them on this device. Or select “API keys” above and enter the passphrase to get them from the server.')
            await keysBox(second).check()
            await expect(passphraseFields(second)).toHaveCount(1)
            await enter(second, 'unlock', 'not the right one')
            await expect(syncSegment(second).getByRole('alert')).toHaveText(words.en.wrong)
            await expect(passphraseFields(second)).toBeFocused()
            expect([await keyOf(second), (await stored(second))?.keys]).toEqual(['', false])
            await enter(second, 'unlock', FIRST)
            await expect(passphraseFields(second)).toHaveCount(0)
            await expect(syncSegment(second).locator('.notice')).toHaveCount(0)
            expect(await keyOf(second)).toBe('sk-first')

            await changeKey(second, 'sk-second')
            expect((await sync(second))[0]).toBe('Settings: sent to the server.')
            expect((await sync(first))[0]).toBe('Settings: updated from the server.')
            expect(await keyOf(first)).toBe('sk-second')

            // A new passphrase: the other device goes on with its key until it has it.
            await keysBox(first).uncheck()
            await expect(keysBox(first)).toBeEnabled()
            await keysBox(first).check()
            await syncSegment(first).getByRole('button', { name: words.en.replace, exact: true }).click()
            await enter(first, 'replace', SECOND)
            expect([await keysOn(webdav, FIRST), await keysOn(webdav, SECOND)]).toEqual([undefined, ['sk-second']])
            await sync(second)
            await expect(syncSegment(second).locator('.notice')).toHaveText(words.en.locked)
            expect(await keyOf(second)).toBe('sk-second')
            await changeKey(first, 'sk-third')
            await sync(first)
            await sync(second)
            expect(await keyOf(second)).toBe('sk-second')
            await enter(second, 'unlock', SECOND)
            await expect(passphraseFields(second)).toHaveCount(0)
            expect(await keyOf(second)).toBe('sk-third')

            for (const page of [first, second]) expect(JSON.stringify(await stored(page))).not.toMatch(/sk-|correct|battery/)
            expect(JSON.stringify(webdav.dav.requests)).not.toMatch(/sk-|correct|battery/)
        })
    })

    test('encrypts after the worker was stopped, and the file on the server is a backup with keys', async ({ configureProvider, context, extensionId, serviceWorker, webdav }) => {
        await configureProvider({ apiKey: 'sk-first' })
        const page = await openBackup(context, extensionId)
        await connect(page, webdav)
        await keysBox(page).check()
        await enter(page, 'on', FIRST)
        await changeKey(page, 'sk-second')
        // A page of the extension without a connection to the worker.
        await page.goto(`chrome-extension://${extensionId}/manifest.json`)
        await stopExtensionWorker(context, serviceWorker, page)
        const former = envelopeOf(webdav)
        await runNow(page)
        await expectFreshWorker(context, serviceWorker)
        expect(await keysOn(webdav, FIRST)).toEqual(['sk-second'])
        expect(envelopeOf(webdav).salt).toBe(former.salt)
        expect(envelopeOf(webdav).iv).not.toBe(former.iv)

        await inFreshProfile(async (otherContext, otherId) => {
            const other = await openBackup(otherContext, otherId)
            const section = other.locator('[data-settings-panel="data"]')
            await chooseBackupFile(section.locator('input[type="file"]'), { name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(webdav.dav.json('settings.json'))) })
            await unlockKeys(section, FIRST)
            await section.getByRole('button', { name: 'Import', exact: true }).click()
            await section.getByRole('button', { name: 'Import now', exact: true }).click()
            await expect.poll(() => keyOf(other)).toBe('sk-second')
        })
    })

    for (const [locale, theme, width] of [['en', 'light', 1280], ['zh-CN', 'dark', 1280], ['zh-CN', 'light', 390]] as const) {
        test(`stays readable and accessible while asking for a passphrase (${locale}, ${theme}, ${width}px)`, async ({ configureProvider, context, extensionId, webdav }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: locale, theme })
            const page = await openBackup(context, extensionId, locale), name = words[locale]
            await page.setViewportSize({ width, height: 900 })
            const shot = async (state: string): Promise<void> => {
                await syncSegment(page).evaluate((element) => { element.scrollIntoView({ block: 'center' }) })
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
                await page.screenshot({ path: info.outputPath(`${state}.png`) })
                await expectAccessible(page, info, { surface: 'options', locale, theme, state: `sync-keys-${state}` })
            }
            await connect(page, webdav, { locale })
            await keysBox(page, locale).check()
            await shot('1-turn-on')
            await enter(page, 'on', FIRST, locale)
            await shot('2-on')

            // Another device sets a new passphrase.
            const file = webdav.dav.json('settings.json') as { settings: Settings }
            webdav.dav.put('settings.json', { ...file, encryptedKeys: await sealKeys([], await derivePassphraseKey(SECOND)) })
            await sync(page, locale)
            await expect(syncSegment(page).locator('.notice')).toHaveText(name.locked)
            await shot('3-locked')
            await keysBox(page, locale).uncheck()
            await expect(keysBox(page, locale)).toBeEnabled()
            await keysBox(page, locale).check()
            await shot('4-unlock')
            await enter(page, 'unlock', FIRST, locale)
            await expect(syncSegment(page).getByRole('alert')).toHaveText(name.wrong)
            await shot('5-wrong')
            await syncSegment(page).getByRole('button', { name: name.replace, exact: true }).click()
            await expect(passphraseFields(page)).toHaveCount(2)
            await shot('6-replace')
        })
    }
})
