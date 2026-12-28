import { openGeneralGroup } from '../fixtures/options-navigation'
import type { HistoryItemV1 } from '@limid/contracts'
import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup'
import type { Worker } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { blockBox, createSnapshot, downloadBackup, exportButton, exportSegment, holdReply, includeKeys, nativeCounts, nativePublicRows, openBackup,
    parseDownload, releaseSnapshot, resumeReply, screenshotBackup, seedNative, snapshotEvents, snapshotPage, waitHeld } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker, test } from '../fixtures/extension'
import { timerClock } from '../fixtures/timer-clock'

test.describe('native consistent backup', () => {
    test('freezes all 250 history/word rows while retranslation, up/down moves, stars, deletion, collection, review and imports commit between pages', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 250, vocabulary: 250, future: true })
        const baseline = await nativePublicRows(serviceWorker)
        const other = await openBackup(context, extensionId)
        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await expect(panel.getByRole('textbox', { name: 'Original' })).toBeVisible()
        await holdReply(serviceWorker, 'page', 100)
        const downloading = page.waitForEvent('download')
        await exportButton(page).click()
        await waitHeld(serviceWorker, 'page')
        await expect(exportSegment(page).getByRole('status')).toHaveText('Reading history… 100 / 250')
        await panel.getByRole('textbox', { name: 'Original' }).fill('Seed passage 0.')
        await panel.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        const historyUp = baseline.history.find((row) => row.id === 'seed-h225')!
        const wordUp = baseline.vocabulary.find((row) => row.id === 'seed-v225')!
        await other.evaluate(async ({ historyUp, wordUp }) => {
            await chrome.runtime.sendMessage({ version: 1, type: 'history.favorite.set', id: 'seed-h220', favorite: false })
            await chrome.runtime.sendMessage({ version: 1, type: 'history.delete', id: 'seed-h149' })
            await chrome.runtime.sendMessage({ version: 1, type: 'history.import', payload: { items: [{ ...historyUp, result: 'Moved history up.', favorite: true, updatedAt: historyUp.updatedAt + 3_000_000 }] } })
            await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.import', payload: { items: [{ ...wordUp, description: 'Moved word up.', reviewCount: 99, updatedAt: wordUp.updatedAt + 3_000_000 }] } })
        }, { historyUp, wordUp })
        await panel.evaluate(async () => {
            await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.review', id: 'seed-v149' })
            await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.collect', payload: { term: 'new seed term', description: 'New collection.', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } })
        })
        await expect(exportSegment(page).getByRole('status')).toHaveText('Reading history… 100 / 250')
        await resumeReply(serviceWorker)
        const first = await parseDownload(await downloading)
        expect(first.file.history).toEqual(baseline.history)
        expect(first.file.vocabulary).toEqual(baseline.vocabulary)
        expect(first.text).not.toContain('privateFixture')
        expect(first.text).not.toContain('favoriteKey')
        const updated = await nativePublicRows(serviceWorker)
        const second = await downloadBackup(page)
        expect(second.file.history).toEqual(updated.history)
        expect(second.file.vocabulary).toEqual(updated.vocabulary)
        expect(second.file.history).toHaveLength(249)
        expect(second.file.history?.find((row) => row.id === 'seed-h0')?.updatedAt).toBeLessThan(baseline.history[0]!.updatedAt)
        expect(second.file.history?.find((row) => row.id === 'seed-h225')).toMatchObject({ result: 'Moved history up.', favorite: true })
        expect(second.file.history?.find((row) => row.id === 'seed-h220')?.favorite).toBe(false)
        expect(second.file.vocabulary).toHaveLength(251)
        expect(second.file.vocabulary?.find((row) => row.id === 'seed-v149')?.reviewCount).toBe(baseline.vocabulary.find((row) => row.id === 'seed-v149')!.reviewCount + 1)
        expect(new Set(first.file.history?.map((row) => row.id)).size).toBe(250)
        expect(server.requests).toHaveLength(1)
    })

    test('keeps captured rows through native clears and real batch imports between pages', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 250, vocabulary: 250 })
        const baseline = await nativePublicRows(serviceWorker)
        const other = await openBackup(context, extensionId)
        await holdReply(serviceWorker, 'page', 100)
        const downloading = page.waitForEvent('download')
        await exportButton(page).click()
        await waitHeld(serviceWorker, 'page')
        await other.evaluate(async (baseline) => {
            await chrome.runtime.sendMessage({ version: 1, type: 'history.clear' })
            await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.clear' })
            await chrome.runtime.sendMessage({ version: 1, type: 'history.import', payload: { items: baseline.history.slice(0, 2) } })
            await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.import', payload: { items: baseline.vocabulary.slice(0, 2) } })
        }, baseline)
        await resumeReply(serviceWorker)
        const first = await parseDownload(await downloading)
        expect(first.file.history).toEqual(baseline.history)
        expect(first.file.vocabulary).toEqual(baseline.vocabulary)
        const second = await downloadBackup(page)
        expect(second.file.history).toHaveLength(2)
        expect(second.file.vocabulary).toHaveLength(2)
    })

    test('schedules a second native connection write after the single capture transaction and exports complete old/new states', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 250, vocabulary: 250 })
        const baseline = await nativePublicRows(serviceWorker)
        await serviceWorker.evaluate(async (baseline) => {
            const open = indexedDB.open('limid', 3)
            const second = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error ?? new Error('Second connection failed')) })
            const original = Reflect.get(IDBDatabase.prototype, 'transaction')
            const order: string[] = []
            Object.assign(globalThis, { __nativeBackupOrder: order })
            let armed = true
            IDBDatabase.prototype.transaction = function (this: IDBDatabase, stores, mode, options) {
                const transaction = original.call(this, stores, mode, options)
                const selected = typeof stores === 'string' ? [stores] : [...stores]
                if (armed && this !== second && mode === 'readonly' && selected.includes('history') && selected.includes('vocabulary')) {
                    armed = false
                    transaction.addEventListener('complete', () => order.push('capture-complete'))
                    const write = original.call(second, ['history', 'vocabulary'], 'readwrite')
                    for (const row of baseline.history) write.objectStore('history').put({ ...row, result: 'After queued write.', updatedAt: row.updatedAt + 20_000, favorite: !row.favorite, favoriteKey: row.favorite ? 0 : 1 })
                    for (const row of baseline.vocabulary) write.objectStore('vocabulary').put({ ...row, description: 'After queued write.', updatedAt: row.updatedAt + 20_000, reviewCount: row.reviewCount + 10 })
                    write.addEventListener('complete', () => { order.push('write-complete'); second.close(); IDBDatabase.prototype.transaction = original })
                }
                return transaction
            }
        }, baseline)
        const first = await downloadBackup(page)
        expect(first.file.history).toEqual(baseline.history)
        expect(first.file.vocabulary).toEqual(baseline.vocabulary)
        expect(await serviceWorker.evaluate(() => (globalThis as typeof globalThis & { __nativeBackupOrder: string[] }).__nativeBackupOrder)).toEqual(['capture-complete', 'write-complete'])
        const second = await downloadBackup(page)
        expect(second.file.history).toHaveLength(250)
        expect(second.file.history?.every((row) => row.result === 'After queued write.')).toBe(true)
        expect(second.file.vocabulary?.every((row) => row.description === 'After queued write.')).toBe(true)
    })

    test('downloads explicit empty blocks, settings-only and defaults without counting empty selections away', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openBackup(context, extensionId)
        const all = await downloadBackup(page)
        expect(all.file).toMatchObject({ history: [], vocabulary: [], includesApiKeys: false })
        expect(all.file.settings?.providers[0]?.apiKey).toBe('')
        await blockBox(page, 'settings').uncheck()
        await blockBox(page, 'vocabulary').uncheck()
        expect((await downloadBackup(page)).file).toMatchObject({ history: [] })
        await blockBox(page, 'history').uncheck()
        await blockBox(page, 'vocabulary').check()
        expect((await downloadBackup(page)).file).toMatchObject({ vocabulary: [] })
        await blockBox(page, 'vocabulary').uncheck()
        await expect(exportButton(page)).toBeDisabled()
        await blockBox(page, 'settings').check()
        const before = (await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.create').length
        await includeKeys(exportSegment(page))
        const settings = await downloadBackup(page)
        expect(settings.file.includesApiKeys).toBe(true)
        expect(settings.file.settings?.providers[0]?.apiKey).toBe('')
        expect(settings.file.encryptedKeys?.data).toBeTruthy()
        expect(settings.text).not.toContain('sk-ok')
        expect(settings.file).not.toHaveProperty('history')
        expect((await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.create')).toHaveLength(before)
    })

    test('exports the actual 5000/10000 native capacities despite retention target and current History filters', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        test.setTimeout(120_000)
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 5000, vocabulary: 10_000, favorites: true })
        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await panel.getByRole('button', { name: 'History', exact: true }).click()
        await panel.getByRole('checkbox', { name: 'Starred only', exact: true }).click()
        await panel.getByRole('searchbox', { name: 'Search history' }).fill('not present in archive')
        await expect(panel.locator('.history-item')).toHaveCount(0)
        // The 15000-row file uses this test's existing 120s budget, not the generic 10s action wait.
        const downloaded = await downloadBackup(page, { timeout: 90_000 })
        expect(downloaded.file.settings?.history.maxItems).toBe(1000)
        expect(downloaded.file.history).toHaveLength(5000)
        expect(downloaded.file.vocabulary).toHaveLength(10_000)
        expect(downloaded.file.history?.every((row) => row.favorite)).toBe(true)
        expect(new Set(downloaded.file.history?.map((row) => row.dedupeKey)).size).toBe(5000)
        expect(new Set(downloaded.file.vocabulary?.map((row) => row.dedupeKey)).size).toBe(10_000)
        expect(await nativeCounts(serviceWorker)).toEqual({ history: 5000, vocabulary: 10_000 })
    })

    for (const capacity of [{ history: 5001, vocabulary: 0 }, { history: 0, vocabulary: 10_001 }]) {
        test(`refuses abnormal native counts ${capacity.history}/${capacity.vocabulary} without pruning`, async ({ context, extensionId, serviceWorker }) => {
            const page = await openBackup(context, extensionId)
            await seedNative(serviceWorker, capacity)
            const downloads: unknown[] = []
            page.on('download', (value) => downloads.push(value))
            await exportButton(page).click()
            await expect(exportSegment(page).getByRole('alert')).toContainText('64 MiB')
            expect(downloads).toHaveLength(0)
            expect(await nativeCounts(serviceWorker)).toEqual(capacity)
            await expect(exportButton(page)).toBeEnabled()
        })
    }

    test('rejects 64 maximal CJK results above 64 MiB in the real Worker, with no download or source loss', async ({ context, extensionId, serviceWorker }) => {
        test.setTimeout(120_000)
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 64, resultChars: 400_000, resultKind: 'cjk' })
        const downloads: unknown[] = []
        page.on('download', (value) => downloads.push(value))
        await exportButton(page).click()
        await expect(exportSegment(page).getByRole('alert')).toContainText('64 MiB', { timeout: 30_000 })
        expect(downloads).toHaveLength(0)
        expect(await nativeCounts(serviceWorker)).toEqual({ history: 64, vocabulary: 0 })
        await blockBox(page, 'history').uncheck()
        expect((await downloadBackup(page)).file).not.toHaveProperty('history')
        expect(await nativeCounts(serviceWorker)).toEqual({ history: 64, vocabulary: 0 })
    })

    test('downloads exactly 64 MiB and rejects one extra pretty-file byte after an otherwise valid capture', async ({ context, extensionId, serviceWorker }) => {
        test.setTimeout(120_000)
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 170 })
        const baseline = await downloadBackup(page)
        for (const row of baseline.file.history ?? []) row.result = ''
        let remaining = MAX_BACKUP_FILE_BYTES - Buffer.byteLength(JSON.stringify(baseline.file, null, 2), 'utf8')
        const lengths = (baseline.file.history ?? []).map((row) => { const length = Math.min(400_000, remaining); remaining -= length; return { id: row.id, length } })
        expect(remaining).toBe(0)
        await serviceWorker.evaluate(async (lengths) => {
            const request = indexedDB.open('limid', 3)
            const db = await new Promise<IDBDatabase>((resolve) => { request.onsuccess = () => resolve(request.result) })
            const read = db.transaction('history').objectStore('history').getAll()
            const rows = await new Promise<HistoryItemV1[]>((resolve) => { read.onsuccess = () => resolve(read.result as HistoryItemV1[]) })
            const write = db.transaction('history', 'readwrite')
            const done = new Promise<void>((resolve, reject) => { write.oncomplete = () => resolve(); write.onabort = () => reject(write.error ?? new Error('Size seed failed')) })
            for (const row of rows) write.objectStore('history').put({ ...row, result: 'a'.repeat(lengths.find((entry) => entry.id === row.id)!.length) })
            await done
            db.close()
        }, lengths)
        const exact = await downloadBackup(page)
        expect(exact.bytes).toBe(67_108_864)
        expect(exact.file.history).toHaveLength(170)
        await serviceWorker.evaluate(async (id) => {
            const open = indexedDB.open('limid', 3)
            const db = await new Promise<IDBDatabase>((resolve) => { open.onsuccess = () => resolve(open.result) })
            const read = db.transaction('history').objectStore('history').get(id)
            const row = await new Promise<HistoryItemV1>((resolve) => { read.onsuccess = () => resolve(read.result as HistoryItemV1) })
            const write = db.transaction('history', 'readwrite')
            const done = new Promise<void>((resolve, reject) => { write.oncomplete = () => resolve(); write.onabort = () => reject(write.error ?? new Error('One-byte seed failed')) })
            write.objectStore('history').put({ ...row, result: `${row.result}a` })
            await done
            db.close()
        }, lengths.at(-1)!.id)
        const extra: unknown[] = []
        page.on('download', (value) => extra.push(value))
        await exportButton(page).click()
        await expect(exportSegment(page).getByRole('alert')).toContainText('64 MiB', { timeout: 30_000 })
        expect(extra).toHaveLength(0)
        expect(await nativeCounts(serviceWorker)).toEqual({ history: 170, vocabulary: 0 })
    })

    test('binds actual Options documents, rejects Side Panel/content requests and forged owners, and permits idempotent release', async ({ context, extensionId, serviceWorker, openFixturePage }) => {
        const a = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 2 })
        const b = await openBackup(context, extensionId)
        const first = await createSnapshot(a)
        expect(await snapshotPage(b, first.token, 'history')).toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-expired' } } })
        await releaseSnapshot(b, first.token)
        expect(await snapshotPage(a, first.token, 'history')).toMatchObject({ type: 'backup.snapshot.page', payload: { total: 2 } })
        await expect(b.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'backup.snapshot.create', payload: { history: true, vocabulary: false }, owner: 'forged' }))).resolves.toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-invalid' } } })
        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        expect(await panel.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'backup.snapshot.create', payload: { history: true, vocabulary: false } }))).toBeUndefined()
        const web = await openFixturePage()
        const inspector = await context.newCDPSession(web)
        const worlds: { id: number; auxData?: { isDefault?: boolean } }[] = []
        inspector.on('Runtime.executionContextCreated', (event: { context: { id: number; auxData?: { isDefault?: boolean } } }) => worlds.push(event.context))
        await inspector.send('Runtime.enable')
        await expect.poll(() => worlds.filter((world) => world.auxData?.isDefault === false).length).toBeGreaterThan(0)
        let checked = false
        for (const world of worlds.filter((world) => world.auxData?.isDefault === false)) {
            const identity = await inspector.send('Runtime.evaluate', { contextId: world.id, expression: 'typeof chrome !== "undefined" && chrome.runtime?.id', returnByValue: true }) as { result: { value?: string } }
            if (identity.result.value !== extensionId) continue
            const reply = await inspector.send('Runtime.evaluate', { contextId: world.id, expression: 'chrome.runtime.sendMessage({ version: 1, type: "backup.snapshot.create", payload: { history: true, vocabulary: false } })', awaitPromise: true, returnByValue: true }) as { result: { type: string }; exceptionDetails?: unknown }
            expect(reply.exceptionDetails).toBeUndefined()
            expect(reply.result.type).toBe('undefined')
            checked = true
        }
        expect(checked).toBe(true)
        await inspector.detach()
        await releaseSnapshot(a, first.token)
        await releaseSnapshot(a, first.token)
        await releaseSnapshot(a, randomUUID())
        const second = await createSnapshot(b)
        await releaseSnapshot(b, second.token)
    })

    test('stops a stalled actual MV3 Worker, expires old tokens, and manually exports preserved current v3 data', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 250, vocabulary: 2, favorites: false })
        const baseline = await nativePublicRows(serviceWorker)
        const old = await createSnapshot(page)
        await releaseSnapshot(page, old.token)
        await holdReply(serviceWorker, 'page', 100)
        const downloads: unknown[] = []
        page.on('download', (value) => downloads.push(value))
        await exportButton(page).click()
        await waitHeld(serviceWorker, 'page')
        await stopExtensionWorker(context, serviceWorker, page)
        await expectFreshWorker(context, serviceWorker)
        await expect(exportSegment(page).getByRole('alert')).toHaveText('Could not read or prepare the backup. Export the backup again.')
        expect(downloads).toHaveLength(0)
        expect(await snapshotPage(page, old.token, 'history')).toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-expired' } } })
        const next = await downloadBackup(page)
        expect(next.file.history).toEqual(baseline.history)
        expect(next.file.vocabulary).toEqual(baseline.vocabulary)
        expect(next.file.history?.every((row) => !row.favorite)).toBe(true)
    })

    test('measures actual 4 MiB/100-row replies and fits full-length control text/result rows without truncation', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 3, resultChars: 400_000, resultKind: 'control' })
        const manifest = await createSnapshot(page, { history: true, vocabulary: false })
        for (let offset = 0; offset < 3; offset += 1) {
            const response = await snapshotPage(page, manifest.token, 'history', offset)
            expect(response.type).toBe('backup.snapshot.page')
            if (response.type !== 'backup.snapshot.page') throw new Error('Expected native page')
            expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(4_194_304)
            expect(response.payload.items).toHaveLength(1)
            expect(response.payload.items.length).toBeLessThanOrEqual(100)
            expect(response.payload.items[0]?.id).toBe(`seed-h${offset}`)
            const item = response.payload.items[0] as HistoryItemV1
            expect(item.text.length).toBe(20_000)
            expect(item.result.length).toBe(400_000)
        }
        await releaseSnapshot(page, manifest.token)
        expect((await downloadBackup(page)).file.history).toHaveLength(3)
    })

    test('recovers from an actual cursor failure without clearing source data or retaining the building reservation', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 2, vocabulary: 2 })
        const baseline = await nativePublicRows(serviceWorker)
        await serviceWorker.evaluate(() => {
            const original = Reflect.get(IDBObjectStore.prototype, 'openCursor')
            Object.assign(globalThis, { __restoreBackupCursor: () => { IDBObjectStore.prototype.openCursor = original } })
            IDBObjectStore.prototype.openCursor = function (this: IDBObjectStore, query, direction) {
                if (this.name === 'history') throw new DOMException('Fixture read failed', 'UnknownError')
                return original.call(this, query, direction)
            }
        })
        const downloads: unknown[] = []
        page.on('download', (value) => downloads.push(value))
        await exportButton(page).click()
        await expect(exportSegment(page).getByRole('alert')).toContainText('Could not read or prepare')
        expect(downloads).toHaveLength(0)
        await serviceWorker.evaluate(() => { (globalThis as typeof globalThis & { __restoreBackupCursor: () => void }).__restoreBackupCursor() })
        const next = await downloadBackup(page)
        expect(next.file.history).toEqual(baseline.history)
        expect(next.file.vocabulary).toEqual(baseline.vocabulary)
    })

    for (const phase of ['create', 'page'] as const) {
        test(`times out a real ${phase} reply without a late download, cleans up and permits a fresh manual export`, async ({ context, extensionId, serviceWorker }) => {
            const page = await openBackup(context, extensionId)
            const errors: string[] = []
            page.on('pageerror', (error) => errors.push(error.name))
            await seedNative(serviceWorker, { history: 1 })
            const clock = await timerClock(page, extensionId, { delays: [30_000] })
            await holdReply(serviceWorker, phase, phase === 'page' ? 0 : undefined)
            const downloads: unknown[] = []
            page.on('download', (value) => downloads.push(value))
            await exportButton(page).click()
            await waitHeld(serviceWorker, phase)
            await expect.poll(async () => (await clock.pending()).some(task => task.remaining === 30_000)).toBe(true)
            await clock.runFor(29_999); await expect(exportSegment(page).getByRole('alert')).toHaveCount(0); await clock.runFor(1)
            await expect(exportSegment(page).getByRole('alert')).toHaveText('Could not read or prepare the backup. Export the backup again.')
            expect(downloads).toHaveLength(0)
            await resumeReply(serviceWorker)
            await expect.poll(async () => (await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.release').length).toBeGreaterThan(0)
            expect(downloads).toHaveLength(0)
            expect((await downloadBackup(page)).file.history).toHaveLength(1)
            expect(errors).toEqual([])
            await clock.dispose()
        })
    }

    test('keeps the Options Backup operation during hidden General, observes its token and downloads only once', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await holdReply(serviceWorker, 'create')
        const downloads: unknown[] = []
        page.on('download', (value) => downloads.push(value))
        const downloading = page.waitForEvent('download')
        await exportButton(page).click()
        await waitHeld(serviceWorker, 'create')
        await page.getByRole('button', { name: 'Providers', exact: true }).click()
        await resumeReply(serviceWorker)
        await expect.poll(async () => (await snapshotEvents(serviceWorker)).filter((type) => type === 'backup.snapshot.release').length).toBe(1)
        await expect.poll(() => downloads.length).toBe(1)
        const file = (await parseDownload(await downloading)).file
        expect(file.includesApiKeys).toBe(false)
        expect(file.settings?.schemaVersion).toBe(3)
        expect(file.history).toEqual([])
        expect(file.vocabulary).toEqual([])
        await openGeneralGroup(page, 'data')
        await expect(exportSegment(page).getByRole('status')).toHaveText('Backup download started.')
        expect(downloads).toHaveLength(1)
    })

    test('exports committed data with fixed wall clock and failed session notifications, without writing any revision itself', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 1, vocabulary: 1 })
        const baseline = await nativePublicRows(serviceWorker)
        await serviceWorker.evaluate(() => {
            const clock = Date.now
            const set = chrome.storage.session.set.bind(chrome.storage.session)
            Object.assign(globalThis, { __backupSessionWrites: 0, __restoreBackupSessionTest: () => { Date.now = clock; chrome.storage.session.set = set } })
            Date.now = () => 0
            chrome.storage.session.set = () => { (globalThis as typeof globalThis & { __backupSessionWrites: number }).__backupSessionWrites += 1; return Promise.reject(new Error('Fixture notification failure')) }
        })
        try {
            const response: unknown = await page.evaluate(async (word) => {
                await chrome.runtime.sendMessage({ version: 1, type: 'history.favorite.set', id: 'seed-h0', favorite: false })
                return chrome.runtime.sendMessage<unknown, unknown>({ version: 1, type: 'vocabulary.import', payload: { items: [{ ...word, description: 'Committed despite notification failure.', updatedAt: word.updatedAt + 1 }] } })
            }, baseline.vocabulary[0]!)
            // The committed import does not depend on the notification that fails here; export itself remains read-only.
            expect(response).toEqual({ version: 1, type: 'vocabulary.imported', payload: { added: 0, updated: 1, skipped: 0, overflow: 0 } })
            const before = await serviceWorker.evaluate(() => (globalThis as typeof globalThis & { __backupSessionWrites: number }).__backupSessionWrites)
            const file = await downloadBackup(page)
            expect(file.file.history).toEqual([{ ...baseline.history[0], favorite: false }])
            expect(file.file.vocabulary).toEqual([{ ...baseline.vocabulary[0], description: 'Committed despite notification failure.', updatedAt: baseline.vocabulary[0]!.updatedAt + 1 }])
            expect(await serviceWorker.evaluate(() => (globalThis as typeof globalThis & { __backupSessionWrites: number }).__backupSessionWrites)).toBe(before)
        } finally {
            await serviceWorker.evaluate(() => { (globalThis as typeof globalThis & { __restoreBackupSessionTest: () => void }).__restoreBackupSessionTest() })
        }
    })
})

async function advanceLease(worker: Worker) {
    await worker.evaluate(() => {
        const original = performance.now.bind(performance)
        Object.assign(globalThis, { __restoreBackupClock: () => { performance.now = original } })
        performance.now = () => original() + 60_001
    })
}
for (const layout of [
    { locale: 'en', theme: 'light', width: 1024 }, { locale: 'en', theme: 'dark', width: 320 },
    { locale: 'zh-CN', theme: 'light', width: 320 }, { locale: 'zh-CN', theme: 'dark', width: 1024 },
] as const) {
    test(`backup states and keyboard focus ${layout.locale} ${layout.theme} ${layout.width}x800`, async ({ configureProvider, context, extensionId, serviceWorker }, info) => {
        test.setTimeout(120_000)
        await configureProvider({ apiKey: 'sk-ok', language: layout.locale, theme: layout.theme })
        const a = await openBackup(context, extensionId, layout.locale)
        await a.setViewportSize({ width: layout.width, height: 800 })
        const history = blockBox(a, 'history', layout.locale)
        await history.focus()
        await a.keyboard.press('Space')
        await expect(history).not.toBeChecked()
        await a.keyboard.press('Space')
        await expect(history).toBeChecked()
        await screenshotBackup(a, info, 'empty-focus.png')
        await holdReply(serviceWorker, 'create')
        const downloading = a.waitForEvent('download')
        await exportButton(a).focus()
        await a.keyboard.press('Enter')
        await waitHeld(serviceWorker, 'create')
        await expect(exportSegment(a).getByRole('status')).toHaveText(layout.locale === 'en' ? 'Reading backup data…' : '读取备份数据…')
        await screenshotBackup(a, info, 'capturing.png')
        const b = await openBackup(context, extensionId, layout.locale)
        await b.setViewportSize({ width: layout.width, height: 800 })
        await exportButton(b).click()
        await expect(exportSegment(b).getByRole('alert')).toContainText(layout.locale === 'en' ? 'Another backup export' : '另一个备份导出')
        await screenshotBackup(b, info, 'busy.png')
        await resumeReply(serviceWorker)
        await parseDownload(await downloading)
        await expect(exportSegment(a).getByRole('status')).toHaveText(layout.locale === 'en' ? 'Backup download started.' : '已开始下载备份。')
        await seedNative(serviceWorker, { history: 250 })
        await holdReply(serviceWorker, 'page', 0)
        await exportButton(a).click()
        await waitHeld(serviceWorker, 'page')
        await advanceLease(serviceWorker)
        await resumeReply(serviceWorker)
        await expect(exportSegment(a).getByRole('alert')).toContainText(layout.locale === 'en' ? 'interrupted' : '已中断')
        await serviceWorker.evaluate(() => { (globalThis as typeof globalThis & { __restoreBackupClock: () => void }).__restoreBackupClock() })
        await screenshotBackup(a, info, 'expired.png')
        await seedNative(serviceWorker, { history: 5001 })
        await exportButton(a).click()
        await expect(exportSegment(a).getByRole('alert')).toContainText('64 MiB')
        await screenshotBackup(a, info, 'too-large.png')
        await history.uncheck()
        await downloadBackup(a)
        await expect(exportButton(a)).toBeFocused()
        await screenshotBackup(a, info, 'download-started-focus.png')
        expect(await nativeCounts(serviceWorker)).toEqual({ history: 5001, vocabulary: 0 })
    })
}
