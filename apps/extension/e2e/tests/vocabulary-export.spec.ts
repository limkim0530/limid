import { chooseBackupFile } from '../fixtures/page-controls'
import { chooseSettingsRadio, openGeneralGroup } from '../fixtures/options-navigation'
import type { Page, Worker } from '@playwright/test'
import { blockBox, createSnapshot, downloadBackup, exportButton, exportSegment, holdReply, includeKeys, nativeCounts, nativePublicRows, openBackup,
    releaseSnapshot, resumeReply, seedNative, snapshotEvents, snapshotPage, waitHeld } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker, test } from '../fixtures/extension'
import { importVocabulary, openVocabulary, requestVocabulary } from '../fixtures/vocabulary-consistency'
import { downloadWords, importLearningWords, learningButton, learningSegment, learningSelect, nativeLearningSnapshot, rawNativeRows, readLearningDownload, screenshotLearning } from '../fixtures/vocabulary-export'
import { LEARNING_FIELDS, LEARNING_WORDS, learningWordsFile } from '../fixtures/vocabulary-export-data'
import { timerClock } from '../fixtures/timer-clock'

test.describe('vocabulary learning export', () => {
    test('imports the current file through Options, downloads both golden formats and keeps complete source/settings/history unchanged', async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-synthetic' })
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 3 })
        await importLearningWords(page)
        const source = await rawNativeRows(serviceWorker)
        const storage = await serviceWorker.evaluate(async () => ({ local: await chrome.storage.local.get('settings'), session: await chrome.storage.session.get('vocabulary.revision') }))
        const panel = await openVocabulary(context, extensionId)
        await panel.getByRole('searchbox', { name: 'Search vocabulary' }).fill('no-match')
        await expect(panel.getByText('No words match your search.')).toBeVisible()
        const csv = await downloadWords(page, 'csv', info.outputPath('words.csv'))
        expect(csv.fields).toEqual(LEARNING_FIELDS.map((row) => row.csv))
        const anki = await downloadWords(page, 'anki', info.outputPath('words.txt'))
        expect(anki.fields).toEqual(LEARNING_FIELDS.map((row) => row.anki))
        expect(csv.fields).toHaveLength(8)
        expect(anki.fields).toHaveLength(8)
        expect(csv.buffer.toString('utf8')).not.toContain('sk-test-synthetic')
        expect(anki.buffer.toString('utf8')).not.toContain('Seed passage')
        const json = await downloadBackup(page)
        expect(json.file.vocabulary).toEqual([...LEARNING_WORDS].reverse())
        expect(json.file.history).toHaveLength(3)
        expect(json.file.settings?.providers[0]?.apiKey).toBe('')
        await includeKeys(exportSegment(page))
        const withKeys = await downloadBackup(page)
        expect(withKeys.file.encryptedKeys?.data).toBeTruthy()
        expect(withKeys.text).not.toContain('sk-test-synthetic')
        expect(await rawNativeRows(serviceWorker)).toEqual(source)
        expect(await serviceWorker.evaluate(async () => ({ local: await chrome.storage.local.get('settings'), session: await chrome.storage.session.get('vocabulary.revision') }))).toEqual(storage)
        expect(server.requests).toHaveLength(0)
    })

    test('keeps one 250-word capture through collection, review, newer import and clear between pages', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { vocabulary: 250 })
        const baseline = (await nativePublicRows(serviceWorker)).vocabulary
        const other = await openBackup(context, extensionId)
        const panel = await openVocabulary(context, extensionId)
        await holdReply(serviceWorker, 'page', 100)
        const downloading = page.waitForEvent('download')
        await learningButton(page).click()
        await waitHeld(serviceWorker, 'page')
        await expect(learningSegment(page).getByRole('status')).toHaveText('Reading vocabulary… 100 / 250')
        await requestVocabulary(panel, { version: 1, type: 'vocabulary.review', id: 'seed-v149' })
        await requestVocabulary(panel, { version: 1, type: 'vocabulary.collect', payload: { term: 'new term', description: 'New word.', sourceLanguage: 'en', targetLanguage: 'zh-Hans' } })
        const newer = { ...baseline.find((row) => row.id === 'seed-v225')!, description: 'New definition.', reviewCount: 99, updatedAt: 1_000_000 }
        expect(await importVocabulary(other, [newer])).toMatchObject({ type: 'vocabulary.imported', payload: { updated: 1 } })
        const changed = (await nativePublicRows(serviceWorker)).vocabulary
        expect(changed.find((row) => row.id === 'seed-v149')?.reviewCount).toBe(baseline.find((row) => row.id === 'seed-v149')!.reviewCount + 1)
        await requestVocabulary(other, { version: 1, type: 'vocabulary.clear' })
        await importVocabulary(other, [newer, baseline[0]!])
        await resumeReply(serviceWorker)
        expect((await readLearningDownload(await downloading, 'csv')).fields).toEqual(baseline.map((row) => [row.term, row.description]))
        const current = await rawNativeRows(serviceWorker)
        const rows = (await nativePublicRows(serviceWorker)).vocabulary
        expect(rows).toHaveLength(2)
        expect((await downloadWords(page, 'anki')).fields).toEqual(rows.map((row) => [row.term, row.description]))
        expect(await rawNativeRows(serviceWorker)).toEqual(current)
    })

    test('reads past stale zero/unknown counts and treats both genuinely empty formats as no download', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await expect(learningSegment(page).locator('[data-vocabulary-export-count]')).toHaveText('0 words in the library')
        await seedNative(serviceWorker, { vocabulary: 3 })
        const baseline = (await nativePublicRows(serviceWorker)).vocabulary
        expect((await downloadWords(page, 'csv')).fields).toEqual(baseline.map((row) => [row.term, row.description]))
        await page.evaluate(() => {
            const original: (message: unknown) => Promise<unknown> = Reflect.get(chrome.runtime, 'sendMessage')
            Reflect.set(chrome.runtime, 'sendMessage', (message: unknown) => (message as { type?: string }).type === 'vocabulary.stats' ? Promise.reject(new Error('Isolated count fault')) : original.call(chrome.runtime, message))
            window.dispatchEvent(new Event('focus'))
        })
        await expect(learningSegment(page).locator('[data-vocabulary-export-count]')).toHaveText('count unknown')
        expect((await downloadWords(page, 'anki')).fields).toEqual(baseline.map((row) => [row.term, row.description]))
        const downloads: unknown[] = []
        page.on('download', (download) => downloads.push(download))
        await requestVocabulary(page, { version: 1, type: 'vocabulary.clear' })
        for (const format of ['csv', 'anki']) {
            await chooseSettingsRadio(learningSegment(page), /^(Learning file format|学习文件格式)$/, format)
            await learningButton(page).click()
            await expect(learningSegment(page).getByRole('status')).toHaveText('The vocabulary is empty. No learning file was generated.')
            await expect(learningButton(page)).toBeEnabled()
        }
        expect(downloads).toHaveLength(0)
    })

    test('shares one local gate, preserves the other Options snapshot, and keeps snapshot ownership Options-only', async ({ context, extensionId, serviceWorker }) => {
        const a = await openBackup(context, extensionId)
        const b = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { vocabulary: 2 })
        await holdReply(serviceWorker, 'create')
        const downloading = a.waitForEvent('download')
        await learningButton(a).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
        await waitHeld(serviceWorker, 'create')
        await expect(exportButton(a)).toBeDisabled()
        await expect(exportButton(a)).toHaveText('Export backup')
        await expect(a.locator('input[type="file"]')).toBeDisabled()
        await expect(learningSelect(a)).toBeDisabled()
        await a.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
        await expect(learningSegment(a).getByRole('status')).toHaveText('Reading vocabulary…')
        await learningButton(b).click()
        await expect(learningSegment(b).getByRole('alert')).toHaveText('Another data export is still running. Wait for it to finish, then export the words again.')
        expect((await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.create')).toHaveLength(2)
        await resumeReply(serviceWorker)
        expect((await readLearningDownload(await downloading, 'csv')).fields).toHaveLength(2)
        expect((await downloadWords(b, 'anki')).fields).toHaveLength(2)
        const manifest = await createSnapshot(a, { history: false, vocabulary: true })
        expect(await snapshotPage(b, manifest.token, 'vocabulary')).toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-expired' } } })
        await releaseSnapshot(b, manifest.token)
        expect((await snapshotPage(a, manifest.token, 'vocabulary')).type).toBe('backup.snapshot.page')
        const panel = await openVocabulary(context, extensionId)
        expect(await panel.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'backup.snapshot.create', payload: { history: false, vocabulary: true } }))).toBeUndefined()
        await releaseSnapshot(a, manifest.token)
    })

    for (const phase of ['create', 'page'] as const) {
        test(`keeps a hidden General ${phase} operation with the same client and downloads only once`, async ({ context, extensionId, serviceWorker }) => {
            const page = await openBackup(context, extensionId)
            await seedNative(serviceWorker, { vocabulary: 125 })
            const baseline = (await nativePublicRows(serviceWorker)).vocabulary
            const source = await rawNativeRows(serviceWorker)
            await holdReply(serviceWorker, phase, phase === 'page' ? 100 : undefined)
            const downloads: unknown[] = []
            page.on('download', (download) => downloads.push(download))
            const downloading = page.waitForEvent('download')
            await learningButton(page).click()
            await waitHeld(serviceWorker, phase)
            await page.getByRole('button', { name: 'Providers', exact: true }).click()
            await resumeReply(serviceWorker)
            await expect.poll(async () => (await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.release').length).toBe(1)
            await expect.poll(() => downloads.length).toBe(1)
            const file = await readLearningDownload(await downloading, 'csv')
            expect(file.fields).toHaveLength(125)
            expect(file.fields).toEqual(baseline.map(row => [row.term, row.description]))
            expect(await rawNativeRows(serviceWorker)).toEqual(source)
            await openGeneralGroup(page, 'data')
            await expect(learningSelect(page)).toHaveValue('csv')
            await expect(learningSegment(page).getByRole('status')).toHaveText('Download started for 125 words (CSV).')
            expect(downloads).toHaveLength(1)
        })
        test(`times out a real ${phase} reply and rejects its late completion before a manual retry`, async ({ context, extensionId, serviceWorker }) => {
            const page = await openBackup(context, extensionId)
            await seedNative(serviceWorker, { vocabulary: 125 })
            const clock = await timerClock(page, extensionId, { delays: [30_000] })
            await holdReply(serviceWorker, phase, phase === 'page' ? 100 : undefined)
            const downloads: unknown[] = []
            page.on('download', (download) => downloads.push(download))
            await learningButton(page).click()
            await waitHeld(serviceWorker, phase)
            await expect.poll(async () => (await clock.pending()).some(task => task.remaining === 30_000)).toBe(true)
            await clock.runFor(29_999); await expect(learningSegment(page).getByRole('alert')).toHaveCount(0); await clock.runFor(1)
            await expect(learningSegment(page).getByRole('alert')).toHaveText('Could not read or prepare the learning file. Export the words again.')
            expect(downloads).toHaveLength(0)
            await resumeReply(serviceWorker)
            await expect.poll(async () => (await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.release').length).toBe(1)
            expect(downloads).toHaveLength(0)
            expect((await downloadWords(page, 'anki')).fields).toHaveLength(125)
            await clock.dispose()
        })
    }

    for (const action of ['reload', 'close'] as const) {
        test(`destroys the Options document by ${action}; the original lease reclaims its ready snapshot without a late download`, async ({ context, extensionId, serviceWorker }) => {
            let page = await openBackup(context, extensionId)
            await seedNative(serviceWorker, { vocabulary: 2 })
            await holdReply(serviceWorker, 'create')
            const downloads: unknown[] = []
            page.on('download', (download) => downloads.push(download))
            await learningButton(page).click()
            await waitHeld(serviceWorker, 'create')
            if (action === 'reload') { await page.reload(); await openGeneralGroup(page, 'data') }
            else { await page.close(); page = await openBackup(context, extensionId) }
            await resumeReply(serviceWorker)
            await learningButton(page).click()
            await expect(learningSegment(page).getByRole('alert')).toContainText('Another data export')
            expect(downloads).toHaveLength(0)
            await advanceIdleLease(serviceWorker)
            expect((await downloadWords(page, 'csv')).fields).toHaveLength(2)
        })
    }

    test('stops the actual Worker during transfer, expires the old token and recovers with one manual export', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { vocabulary: 125 })
        const clock = await timerClock(page, extensionId, { delays: [30_000] })
        await page.evaluate(() => {
            const original: (message: unknown) => Promise<unknown> = Reflect.get(chrome.runtime, 'sendMessage')
            Reflect.set(chrome.runtime, 'sendMessage', (message: unknown) => {
                const request = message as { type?: string; payload?: { token?: string } }
                if (request.type === 'backup.snapshot.page') Object.assign(globalThis, { __limidE2ESeenToken: request.payload?.token })
                return original.call(chrome.runtime, message)
            })
        })
        await holdReply(serviceWorker, 'page', 100)
        const downloads: unknown[] = []
        page.on('download', (download) => downloads.push(download))
        await learningButton(page).click()
        await waitHeld(serviceWorker, 'page')
        const token = await page.evaluate(() => (globalThis as typeof globalThis & { __limidE2ESeenToken: string }).__limidE2ESeenToken)
        await stopExtensionWorker(context, serviceWorker, page)
        await expectFreshWorker(context, serviceWorker)
        await clock.runFor(30_001)
        await expect(learningSegment(page).getByRole('alert')).toBeVisible()
        await clock.dispose()
        expect(downloads).toHaveLength(0)
        expect(await snapshotPage(page, token, 'vocabulary')).toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-expired' } } })
        expect((await downloadWords(page, 'anki')).fields).toHaveLength(125)
        expect(downloads).toHaveLength(1)
    })

    for (const fault of ['offset', 'duplicate', 'transport', 'download'] as const) {
        test(`rejects ${fault} failures after real reading without partial files or automatic retry`, async ({ context, extensionId, serviceWorker }) => {
            const page = await openBackup(context, extensionId)
            await seedNative(serviceWorker, { vocabulary: 125 })
            const baseline = await rawNativeRows(serviceWorker)
            await installReplyFault(page, fault)
            const downloads: unknown[] = []
            page.on('download', (download) => downloads.push(download))
            await learningButton(page).click()
            await expect(learningSegment(page).getByRole('alert')).toContainText(fault === 'offset' || fault === 'duplicate' ? 'could not be verified' : 'Could not read or prepare')
            await expect(learningButton(page)).toBeEnabled()
            await expect(exportButton(page)).toBeEnabled()
            expect(downloads).toHaveLength(0)
            expect((await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.create')).toHaveLength(1)
            expect(await rawNativeRows(serviceWorker)).toEqual(baseline)
            expect(await page.locator('a[download]').count()).toBe(0)
            await restoreReplyFault(page)
            expect((await downloadWords(page, 'anki')).fields).toHaveLength(125)
            expect(downloads).toHaveLength(1)
        })
    }

    test('keeps source rows after an actual readonly cursor exception and recovers manually', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { vocabulary: 2 })
        const baseline = await rawNativeRows(serviceWorker)
        await serviceWorker.evaluate(() => {
            const original = Reflect.get(IDBObjectStore.prototype, 'openCursor')
            Object.assign(globalThis, { __limidE2ERestoreCursor: () => { IDBObjectStore.prototype.openCursor = original } })
            IDBObjectStore.prototype.openCursor = function (this: IDBObjectStore, query, direction) {
                if (this.name === 'vocabulary') throw new DOMException('Isolated readonly fault', 'UnknownError')
                return original.call(this, query, direction)
            }
        })
        const downloads: unknown[] = []
        page.on('download', (download) => downloads.push(download))
        await learningButton(page).click()
        await expect(learningSegment(page).getByRole('alert')).toContainText('Could not read or prepare')
        expect(downloads).toHaveLength(0)
        await serviceWorker.evaluate(() => { (globalThis as typeof globalThis & { __limidE2ERestoreCursor(): void }).__limidE2ERestoreCursor() })
        expect(await rawNativeRows(serviceWorker)).toEqual(baseline)
        expect((await downloadWords(page, 'csv')).fields).toHaveLength(2)
    })

    test('exports all 10000 current native words without increasing reviews or bypassing capacity', async ({ context, extensionId, serviceWorker }, info) => {
        test.setTimeout(120_000)
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { vocabulary: 10_000 })
        const baseline = await test.step('Read all native rows into a full-field digest and learning columns', () => nativeLearningSnapshot(serviceWorker))
        expect(baseline.state.counts).toEqual({ history: 0, vocabulary: 10_000 })
        expect(baseline.fields).toHaveLength(10_000)
        const exported = await test.step('Download all 10000 words through the actual learning exporter', () => downloadWords(page, 'anki'))
        expect(exported.fields).toEqual(baseline.fields)
        const after = await test.step('Recheck every native field after the download', () => nativeLearningSnapshot(serviceWorker))
        expect(after.state).toEqual(baseline.state)
        expect(await nativeCounts(serviceWorker)).toEqual({ history: 0, vocabulary: 10_000 })
        await info.attach('native-learning-proof', { body: JSON.stringify({ sourceBytes: baseline.state.bytes, proofBytes: baseline.proofBytes, counts: baseline.state.counts, digestBefore: baseline.state.digest, digestAfter: after.state.digest }), contentType: 'application/json' })
    })

    test('retains the complete source 64 MiB gate even when two columns are smaller, then downloads legal large text', async ({ context, extensionId, serviceWorker }, info) => {
        test.setTimeout(120_000)
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { vocabulary: 57 })
        await setNativeDescriptions(serviceWorker, '\0'.repeat(200_000))
        const before = await nativeVocabularyDigest(serviceWorker)
        expect(before.bytes).toBeGreaterThan(67_108_864)
        // The compact source uses six JSON bytes per NUL, whereas the learning
        // copy would use one. This refusal must happen before the new encoder.
        expect(57 * 200_000 + 2_000).toBeLessThan(67_108_864)
        const downloads: unknown[] = []
        page.on('download', (download) => downloads.push(download))
        await learningButton(page).click()
        await expect(learningSegment(page).getByRole('alert')).toContainText('64 MiB', { timeout: 30_000 })
        expect(downloads).toHaveLength(0)
        expect(await nativeVocabularyDigest(serviceWorker)).toEqual(before)
        await setNativeDescriptions(serviceWorker, '汉'.repeat(400_000))
        await requestVocabulary(page, { version: 1, type: 'vocabulary.forget', id: 'seed-v55' })
        await requestVocabulary(page, { version: 1, type: 'vocabulary.forget', id: 'seed-v56' })
        const smaller = await nativeVocabularyDigest(serviceWorker)
        expect(smaller.bytes).toBeLessThan(67_108_864)
        const file = await downloadWords(page, 'csv')
        expect(file.fields).toHaveLength(55)
        expect(file.fields.every((row) => row[1] === '汉'.repeat(400_000))).toBe(true)
        expect(file.buffer.byteLength).toBeGreaterThan(66_000_000)
        expect(await nativeVocabularyDigest(serviceWorker)).toEqual(smaller)
        await info.attach('large-learning-bytes', { body: JSON.stringify({ sourceBytes: smaller.bytes, fileBytes: file.buffer.byteLength, count: file.fields.length }), contentType: 'application/json' })
    })

    test('encodes current C0 and lone UTF-16 values without changing stored strings or JSON', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        const word = { ...LEARNING_WORDS[0]!, description: 'NUL \0, lone \ud800, CR\r\nnext\tfield "quote"' }
        const input = page.locator('input[type="file"]')
        await chooseBackupFile(input, { name: 'control.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(learningWordsFile([word]))) })
        const summary = page.locator('[data-backup-summary]')
        await summary.getByRole('button', { name: 'Import', exact: true }).click()
        await summary.getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(page.locator('[data-backup-vocabulary-result]')).toContainText('1 added')
        const baseline = await rawNativeRows(serviceWorker)
        for (const format of ['csv', 'anki'] as const) expect((await downloadWords(page, format)).fields).toEqual([[word.term, 'NUL \0, lone \ufffd, CR\r\nnext\tfield "quote"']])
        await blockBox(page, 'settings').uncheck()
        await blockBox(page, 'history').uncheck()
        expect((await downloadBackup(page)).file.vocabulary).toEqual([word])
        expect(await rawNativeRows(serviceWorker)).toEqual(baseline)
    })

    for (const variant of [
        { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 1024 }, { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 320 },
        { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 320 }, { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 1024 },
    ] as const) {
        test(`shows stable learning states and keyboard focus in ${variant.language}/${variant.theme}/${variant.width}`, async ({ configureProvider, context, extensionId, serviceWorker }, info) => {
            await configureProvider({ apiKey: 'sk-test-screenshot', language: variant.language, theme: variant.theme })
            const page = await openBackup(context, extensionId, variant.language)
            await page.setViewportSize({ width: variant.width, height: 800 })
            if (variant.language === 'en') {
                await importLearningWords(page)
                const downloading = page.waitForEvent('download')
                await learningButton(page).focus()
                await page.keyboard.press('Enter')
                const csv = await readLearningDownload(await downloading, 'csv')
                expect(csv.fields).toEqual(LEARNING_FIELDS.map((row) => row.csv))
                await expect(learningSegment(page).getByRole('status')).toHaveText('Download started for 8 words (CSV).')
                await expect(learningButton(page)).toBeFocused()
                await screenshotLearning(page, info, `csv-${variant.language}-${variant.theme}-${variant.width}.png`)
                await requestVocabulary(page, { version: 1, type: 'vocabulary.clear' })
                await chooseSettingsRadio(learningSegment(page), /^(Learning file format|学习文件格式)$/, 'anki')
                await learningButton(page).focus()
                await page.keyboard.press('Space')
                await expect(learningSegment(page).getByRole('status')).toHaveText('The vocabulary is empty. No learning file was generated.')
                await expect(learningButton(page)).toBeFocused()
                await screenshotLearning(page, info, `anki-empty-${variant.language}-${variant.theme}-${variant.width}.png`)
            } else {
                await seedNative(serviceWorker, { vocabulary: 125 })
                await chooseSettingsRadio(learningSegment(page), /^(Learning file format|学习文件格式)$/, 'anki')
                await installReplyFault(page, 'transport')
                await holdReply(serviceWorker, 'page', 100)
                await learningButton(page).focus()
                await page.keyboard.press('Enter')
                await waitHeld(serviceWorker, 'page')
                await expect(learningSegment(page).getByRole('status')).toHaveText('正在读取生词本… 100 / 125')
                await expect(learningButton(page)).toBeDisabled()
                await expect(exportButton(page)).toBeDisabled()
                await expect(page.locator('input[type="file"]')).toBeDisabled()
                await screenshotLearning(page, info, `busy-${variant.language}-${variant.theme}-${variant.width}.png`)
                await resumeReply(serviceWorker)
                await expect(learningSegment(page).getByRole('alert')).toHaveText('无法读取或生成学习文件，请重新导出生词。')
                await expect(exportButton(page)).toHaveText('导出备份')
                await expect(exportButton(page)).toBeEnabled()
                await expect(page.locator('input[type="file"]')).toBeEnabled()
                await expect(learningButton(page)).toBeFocused()
                await screenshotLearning(page, info, `failed-${variant.language}-${variant.theme}-${variant.width}.png`)
                await restoreReplyFault(page)
                expect((await downloadWords(page, 'anki')).fields).toHaveLength(125)
            }
        })
    }
})

async function advanceIdleLease(worker: Worker) {
    await worker.evaluate(() => {
        const original = performance.now.bind(performance)
        performance.now = () => original() + 60_001
    })
}
type FaultKind = 'offset' | 'duplicate' | 'transport' | 'download'
type FaultGlobal = typeof globalThis & { __limidE2ERestoreReply(): void }
async function installReplyFault(page: Page, fault: FaultKind) {
    await page.evaluate((fault) => {
        const original: (message: unknown) => Promise<unknown> = Reflect.get(chrome.runtime, 'sendMessage')
        const click = Reflect.get(HTMLAnchorElement.prototype, 'click')
        let armed = true
        Reflect.set(chrome.runtime, 'sendMessage', async (message: unknown) => {
            const response = await original.call(chrome.runtime, message)
            const request = message as { type?: string; payload?: { offset?: number } }
            if (fault !== 'download' && armed && request.type === 'backup.snapshot.page' && request.payload?.offset === 100) {
                armed = false
                if (fault === 'transport') throw new Error('Isolated response transport failure')
                const result = response as { payload: { offset: number; items: unknown[] } }
                if (fault === 'offset') result.payload.offset += 1
                else result.payload.items[1] = result.payload.items[0]
            }
            return response
        })
        if (fault === 'download') HTMLAnchorElement.prototype.click = function () { if (armed) { armed = false; throw new Error('Isolated download failure') } click.call(this) }
        Object.assign(globalThis, { __limidE2ERestoreReply: () => { Reflect.set(chrome.runtime, 'sendMessage', original); HTMLAnchorElement.prototype.click = click } })
    }, fault)
}
async function restoreReplyFault(page: Page) { await page.evaluate(() => { (globalThis as FaultGlobal).__limidE2ERestoreReply() }) }
async function setNativeDescriptions(worker: Worker, description: string) {
    await worker.evaluate(async (description) => {
        const opening = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Native open failed')) })
        try {
            const tx = db.transaction('vocabulary', 'readwrite')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Native write aborted')) })
            const read = tx.objectStore('vocabulary').getAll()
            read.onsuccess = () => { for (const row of read.result as Record<string, unknown>[]) tx.objectStore('vocabulary').put({ ...row, description }) }
            await done
        } finally { db.close() }
    }, description)
}
async function nativeVocabularyDigest(worker: Worker) {
    return worker.evaluate(async () => {
        const opening = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Native open failed')) })
        try {
            const tx = db.transaction('vocabulary', 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Native read aborted')) })
            const read = tx.objectStore('vocabulary').getAll()
            const rows = await new Promise<unknown[]>((resolve, reject) => { read.onsuccess = () => resolve(read.result as unknown[]); read.onerror = () => reject(read.error ?? new Error('Native read failed')) })
            await done
            const encoded = new TextEncoder().encode(JSON.stringify(rows))
            const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoded))].map((value) => value.toString(16).padStart(2, '0')).join('')
            return { bytes: encoded.byteLength, digest, count: rows.length }
        } finally { db.close() }
    })
}
