import { chooseBackupFile } from '../fixtures/page-controls'
import type { HistoryItemV1 } from '@limid/contracts'
import type { Page, TestInfo } from '@playwright/test'
import { blockBox, downloadBackup, exportButton, nativePublicRows, openBackup, parseDownload } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker, test } from '../fixtures/extension'
import { chooseHistoryFile, configureNulActions, importHistory, inFreshProfile, listHistory, seedHistoryIdentities, storedHistory, translateIdentity } from '../fixtures/history-identity'
import { OCCUPIED_A, EARLIER, fixtureKey, fixtureRow, historyFile, CURRENT_ORDINARY, CURRENT_NORMAL, NEWER_A, NUL_A, NUL_B } from '../fixtures/history-identity-data'

const publicRow = (row: HistoryItemV1) => ({ ...row })
const payload = (row: HistoryItemV1, modelId?: string) => ({ text: row.text, actionId: row.actionId, sourceLanguage: row.sourceLanguage, targetLanguage: row.targetLanguage, ...(modelId ? { modelId } : {}) })
const counts = (added = 0, updated = 0, skipped = 0, overflow = 0, pruned = 0) => ({ added, updated, skipped, overflow, pruned })
const imported = (result: ReturnType<typeof counts>) => ({ version: 1, type: 'history.imported', payload: result })
async function screenshot(page: Page, info: TestInfo, name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(name) })
}

test.describe('current history identities', () => {
    for (const shape of ['non-current', 'malformed-current'] as const) test(`refuses ${shape} native metadata and recovers only after this isolated test explicitly resets its database`, async ({ context, extensionId, serviceWorker }) => {
        for (const page of context.pages()) await page.close()
        await serviceWorker.evaluate(async (shape) => {
            const request = indexedDB.deleteDatabase('limid')
            await new Promise<void>((resolve, reject) => { request.onsuccess = () => resolve(); request.onerror = () => reject(request.error ?? new Error('Native request failed')) })
            const opening = indexedDB.open('limid', shape === 'non-current' ? 1 : 3)
            opening.onupgradeneeded = () => {
                if (shape === 'malformed-current') {
                    // A corrupt current database has only one store and no indexes.
                    opening.result.createObjectStore('history', { keyPath: 'id' })
                }
            }
            const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Native open failed')) })
            db.close()
        }, shape)
        const page = await context.newPage()
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        const response: unknown = await page.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'history.stats' }))
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'history-failed' } } })
        expect(await serviceWorker.evaluate(async () => (await indexedDB.databases()).filter((db) => db.name === 'limid'))).toEqual([{ name: 'limid', version: shape === 'non-current' ? 1 : 3 }])
        // This fixture is a new temporary Profile; no daily Profile is accessed.
        await page.close()
        await serviceWorker.evaluate(() => new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase('limid')
            request.onsuccess = () => resolve()
            request.onerror = () => reject(request.error ?? new Error('Native request failed'))
        }))
        const recovered = await openBackup(context, extensionId)
        expect(await recovered.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'history.stats' }))).toEqual({ version: 1, type: 'history.stats', payload: { count: 0, favoriteCount: 0 } })
        const metadata = await serviceWorker.evaluate(async () => {
            const opening = indexedDB.open('limid', 3)
            const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Native open failed')) })
            const stores = [...db.objectStoreNames].map((name) => {
                const store = db.transaction(name, 'readonly').objectStore(name)
                return { name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes: [...store.indexNames] }
            })
            db.close()
            return stores
        })
        expect(metadata).toEqual([
            { name: 'history', keyPath: 'id', autoIncrement: false, indexes: ['dedupeKey', 'favorite_updatedAt_id', 'updatedAt_id'] },
            { name: 'vocabulary', keyPath: 'id', autoIncrement: false, indexes: ['dedupeKey', 'updatedAt_id'] },
        ])
    })
    test('reads current explicit fields unchanged, reuses real workbench/Port ids, separates NUL identities and survives a real Worker restart', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
        const options = await openBackup(context, extensionId)
        await configureNulActions(options)
        await seedHistoryIdentities(serviceWorker, [CURRENT_NORMAL, NUL_A, CURRENT_ORDINARY])
        const baseline = await storedHistory(serviceWorker)
        const read = await listHistory(options)
        expect(read.find((row) => row.id === CURRENT_ORDINARY.id)).toEqual(publicRow(CURRENT_ORDINARY))
        expect(await storedHistory(serviceWorker)).toEqual(baseline)
        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await panel.locator('#workbench-input').fill(CURRENT_NORMAL.text)
        await panel.locator('.run-bar').getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        const normal = (await listHistory(options)).find((row) => row.id === CURRENT_NORMAL.id)!
        expect(normal).toMatchObject({ id: CURRENT_NORMAL.id, dedupeKey: CURRENT_NORMAL.dedupeKey, createdAt: 5, favorite: true, text: CURRENT_NORMAL.text })
        expect(normal.updatedAt).toBeGreaterThan(CURRENT_NORMAL.updatedAt)
        expect(normal.result).not.toBe(CURRENT_NORMAL.result)
        const completedA = await translateIdentity(panel, payload(NUL_A))
        expect(completedA).toMatchObject({ type: 'translation.completed', payload: { historyId: NUL_A.id } })
        const completedB = await translateIdentity(panel, payload(NUL_B))
        expect(completedB.type).toBe('translation.completed')
        if (completedB.type !== 'translation.completed') throw new Error('B did not complete')
        expect(completedB.payload.historyWarning).toBeUndefined()
        expect(completedB.payload.historyId).not.toBe(NUL_A.id)
        let rows = await listHistory(options)
        const a = rows.find((row) => row.id === NUL_A.id)!
        const b = rows.find((row) => row.id === completedB.payload.historyId)!
        expect(a).toMatchObject({ actionId: NUL_A.actionId, text: NUL_A.text, dedupeKey: NUL_A.dedupeKey, createdAt: 7, favorite: true })
        expect(b).toMatchObject({ actionId: NUL_B.actionId, text: NUL_B.text, sourceLanguage: 'auto', targetLanguage: 'en', dedupeKey: fixtureKey(NUL_B), favorite: false })
        expect(b.createdAt).toBeGreaterThan(a.createdAt)
        const again = await translateIdentity(panel, payload(NUL_A, 'other-model'))
        expect(again).toMatchObject({ type: 'translation.completed', payload: { historyId: NUL_A.id } })
        rows = await listHistory(options)
        expect(rows).toHaveLength(4)
        expect(rows.find((row) => row.id === NUL_A.id)).toMatchObject({ dedupeKey: NUL_A.dedupeKey, modelId: 'other-model', createdAt: 7, favorite: true })
        expect(rows.find((row) => row.id === b.id)).toEqual(b)
        const beforeStop = await storedHistory(serviceWorker)
        await stopExtensionWorker(context, serviceWorker, options)
        await options.reload()
        await expectFreshWorker(context, serviceWorker)
        expect(await listHistory(options)).toEqual(rows)
        const current = context.serviceWorkers().find((worker) => worker.url() === serviceWorker.url())!
        expect(await storedHistory(current)).toEqual(beforeStop)
        expect(await importHistory(options, [NUL_A, NUL_B])).toEqual(imported(counts(0, 0, 2)))
        expect(await storedHistory(current)).toEqual(beforeStop)
        expect(server.requests).toHaveLength(4)
    })

    test('recomputes shared source keys, merges file order across two Options documents and ignores notification failure', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const first = await openBackup(context, extensionId)
        const second = await openBackup(context, extensionId)
        const batch = [{ ...NUL_A, dedupeKey: 'f'.repeat(64) }, { ...NUL_B, dedupeKey: 'f'.repeat(64) }, NEWER_A, { ...NEWER_A, favorite: true, result: 'Equal-time result loses' }]
        const replies = await Promise.all([importHistory(first, batch), importHistory(second, batch)])
        expect(replies.filter((reply) => reply.type === 'history.imported' && reply.payload.added === 2)).toHaveLength(1)
        expect(replies.filter((reply) => reply.type === 'history.imported' && reply.payload.skipped === 4)).toHaveLength(1)
        const rows = await listHistory(first)
        expect(rows).toEqual([
            { ...NEWER_A, id: NUL_A.id, dedupeKey: fixtureKey(NUL_A), favorite: true },
            { ...NUL_B, dedupeKey: fixtureKey(NUL_B) },
        ])
        await serviceWorker.evaluate(() => {
            const set = chrome.storage.session.set.bind(chrome.storage.session)
            chrome.storage.session.set = (items: Record<string, unknown>) => 'history.revision' in items ? Promise.reject(new Error('Notification fixture failure')) : set(items)
        })
        const newer = { ...NEWER_A, updatedAt: 600, result: 'Committed despite notification failure.' }
        expect(await importHistory(second, [newer])).toEqual(imported(counts(0, 1)))
        expect(await importHistory(first, [newer, NUL_B])).toEqual(imported(counts(0, 0, 2)))
        expect((await listHistory(first))[0]).toEqual({ ...newer, id: NUL_A.id, dedupeKey: fixtureKey(NUL_A), favorite: true })
        expect((await listHistory(first))[1]).toEqual(rows[1])
        expect(server.requests).toHaveLength(0)
    })

    test('downloads the complete current fields, skips a replay, and restores keys and source ids into a separate empty Profile', async ({ configureProvider, context, extensionId, serviceWorker }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openBackup(context, extensionId)
        await seedHistoryIdentities(serviceWorker, [CURRENT_NORMAL, NUL_A, CURRENT_ORDINARY])
        expect(await importHistory(page, [NUL_B, NEWER_A])).toEqual(imported(counts(1, 1)))
        const expected = (await nativePublicRows(serviceWorker)).history
        await blockBox(page, 'settings').uncheck()
        await blockBox(page, 'vocabulary').uncheck()
        const before = await storedHistory(serviceWorker)
        const [download] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()])
        const result = await parseDownload(download)
        await download.saveAs(info.outputPath('mixed-backup.json'))
        expect(result.file.history).toEqual(expected)
        expect(result.file.formatVersion).toBe(2)
        expect(result.bytes).toBe(Buffer.byteLength(result.text, 'utf8'))
        expect(result.text).not.toContain('favoriteKey')
        expect(result.file.history?.find((row) => row.id === NUL_A.id)?.dedupeKey).toBe(NUL_A.dedupeKey)
        expect(result.file.history?.find((row) => row.id === NUL_B.id)?.dedupeKey).toBe(fixtureKey(NUL_B))
        expect(await storedHistory(serviceWorker)).toEqual(before)
        await chooseHistoryFile(page, result.file)
        await expect(page.locator('[data-backup-history-result]')).toContainText('0 added, 0 updated, 4 skipped')
        expect(await storedHistory(serviceWorker)).toEqual(before)
        await inFreshProfile(async (fresh, id, worker) => {
            const target = await openBackup(fresh, id)
            expect(await storedHistory(worker)).toEqual([])
            await chooseHistoryFile(target, result.file)
            await expect(target.locator('[data-backup-history-result]')).toContainText(/4 added|新增 4 条/)
            const restored = (await nativePublicRows(worker)).history
            expect(restored).toEqual(expected.map((row) => ({ ...row, dedupeKey: fixtureKey(row) })))
            const exported = await downloadBackup(target)
            expect(exported.file.history).toEqual(restored)
            await chooseHistoryFile(target, result.file)
            await expect(target.locator('[data-backup-history-result]')).toContainText(/4 skipped|跳过 4 条/)
            expect((await nativePublicRows(worker)).history).toEqual(restored)
        })
    })

    test('reads the single candidate and writes in one native transaction after a competing connection releases its lock', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        const old = fixtureRow('lock-old', 'Native locked identity.', { favorite: false })
        await seedHistoryIdentities(serviceWorker, [old])
        await serviceWorker.evaluate(async (old) => {
            const opening = indexedDB.open('limid', 3)
            const second = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Second connection failed')) })
            const originalTransaction = Reflect.get(IDBDatabase.prototype, 'transaction')
            const originalGet = Reflect.get(IDBIndex.prototype, 'get')
            const originalPut = Reflect.get(IDBObjectStore.prototype, 'put')
            const scope = { events: [] as string[], reads: [] as boolean[], puts: [] as boolean[], captured: undefined as IDBTransaction | undefined }
            Object.assign(globalThis, { __limidE2EHistoryLock: scope })
            const blocker = originalTransaction.call(second, 'history', 'readwrite')
            const store = blocker.objectStore('history')
            const hold = () => {
                const read = store.get(old.id)
                read.onsuccess = () => {
                    if (!scope.captured) { hold(); return }
                    store.put({ ...old, createdAt: 2, updatedAt: 40, result: 'Newer concurrent row.', favorite: true, favoriteKey: 1 })
                }
            }
            blocker.addEventListener('complete', () => { scope.events.push('blocker-complete'); second.close() })
            hold()
            IDBDatabase.prototype.transaction = function (this: IDBDatabase, stores, mode, options) {
                const transaction = originalTransaction.call(this, stores, mode, options)
                const selected = typeof stores === 'string' ? [stores] : [...stores]
                if (!scope.captured && this !== second && mode === 'readwrite' && selected.includes('history')) {
                    scope.captured = transaction
                    transaction.addEventListener('complete', () => {
                        scope.events.push('repository-complete')
                        IDBDatabase.prototype.transaction = originalTransaction
                        IDBIndex.prototype.get = originalGet
                        IDBObjectStore.prototype.put = originalPut
                    })
                }
                return transaction
            }
            IDBIndex.prototype.get = function (this: IDBIndex, key) {
                const request = originalGet.call(this, key)
                if (this.objectStore.name === 'history' && this.objectStore.transaction === scope.captured) {
                    scope.reads.push(true)
                    request.addEventListener('success', () => scope.events.push('candidate-read'))
                }
                return request
            }
            IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
                if (this.name === 'history' && this.transaction !== blocker) scope.puts.push(this.transaction === scope.captured)
                return key === undefined ? originalPut.call(this, value) : originalPut.call(this, value, key)
            }
        }, old)
        const newer = { ...old, id: 'foreign', createdAt: 8, updatedAt: 50, result: 'Final imported result.' }
        expect(await importHistory(page, [newer])).toEqual(imported(counts(0, 1)))
        expect(await listHistory(page)).toEqual([{ ...newer, id: old.id, dedupeKey: old.dedupeKey, createdAt: 2, favorite: true }])
        expect(await serviceWorker.evaluate(() => {
            const scope = (globalThis as typeof globalThis & { __limidE2EHistoryLock: { events: string[]; reads: boolean[]; puts: boolean[] } }).__limidE2EHistoryLock
            return { events: scope.events, reads: scope.reads, puts: scope.puts }
        })).toEqual({ events: ['blocker-complete', 'candidate-read', 'repository-complete'], reads: [true], puts: [true] })
    })

    test('keeps a current slot occupied by a different identity, rolls back only the failing batch, preserves partial counts and completes a failed save without retry', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openBackup(context, extensionId)
        await configureNulActions(page)
        await seedHistoryIdentities(serviceWorker, [OCCUPIED_A])
        const before = await storedHistory(serviceWorker)
        expect(await importHistory(page, [EARLIER, NEWER_A])).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'history-failed' } } })
        expect(await storedHistory(serviceWorker)).toEqual(before)
        const firstBatch = Array.from({ length: 100 }, (_, index) => fixtureRow(`partial-${index}`, `Committed prior batch ${index}.`, { favorite: false }))
        await chooseHistoryFile(page, historyFile([...firstBatch, NEWER_A]))
        const failure = page.locator('[data-backup-history-result]')
        await expect(failure).toHaveAttribute('role', 'alert')
        await expect(failure).toContainText('100 added, 0 updated, 0 skipped')
        expect(await listHistory(page)).not.toContainEqual(expect.objectContaining({ id: EARLIER.id }))
        const after = await storedHistory(serviceWorker)
        expect(after).toHaveLength(101)
        expect(after.filter((row) => [OCCUPIED_A.id].includes((row as HistoryItemV1).id))).toEqual(before)
        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        const completed = await translateIdentity(panel, payload(NUL_A))
        expect(completed).toMatchObject({ type: 'translation.completed', payload: { historyWarning: 'history-failed' } })
        if (completed.type !== 'translation.completed') throw new Error('Expected usable completion')
        expect(completed.payload.historyId).toBeUndefined()
        expect(completed.payload.text.length).toBeGreaterThan(0)
        expect(await storedHistory(serviceWorker)).toEqual(after)
        expect(server.requests).toHaveLength(1)
        expect(await importHistory(page, [NUL_B])).toEqual(imported(counts(1)))
        expect((await storedHistory(serviceWorker)).filter((row) => [NUL_A.id, OCCUPIED_A.id].includes((row as HistoryItemV1).id))).toEqual(before)
    })

    test('waits for native asynchronous constraint abort before the next queued digest and preserves earlier data', async ({ context, extensionId, serviceWorker }) => {
        const page = await openBackup(context, extensionId)
        await seedHistoryIdentities(serviceWorker, [NUL_A])
        const before = await storedHistory(serviceWorker)
        await serviceWorker.evaluate((occupiedKey) => {
            const originalPut = Reflect.get(IDBObjectStore.prototype, 'put')
            const originalTransaction = Reflect.get(IDBDatabase.prototype, 'transaction')
            const originalDigest = crypto.subtle.digest.bind(crypto.subtle)
            const scope = { phase: 'idle', nextDigest: [] as string[] }
            Object.assign(globalThis, { __limidE2EHistoryAbort: scope })
            IDBDatabase.prototype.transaction = function (this: IDBDatabase, stores, mode, options) {
                const transaction = originalTransaction.call(this, stores, mode, options)
                if (mode === 'readwrite') transaction.addEventListener('abort', () => { scope.phase = 'aborted' })
                return transaction
            }
            IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
                if (this.name === 'history' && (value as HistoryItemV1).text === 'native-async-fault') {
                    scope.phase = 'request-failed'
                    return originalPut.call(this, { ...(value as HistoryItemV1), dedupeKey: occupiedKey })
                }
                return key === undefined ? originalPut.call(this, value) : originalPut.call(this, value, key)
            }
            crypto.subtle.digest = (algorithm, data) => {
                if (new TextDecoder().decode(data).includes('native-recovery-after-abort')) scope.nextDigest.push(scope.phase)
                return originalDigest(algorithm, data)
            }
        }, NUL_A.dedupeKey)
        const failure = importHistory(page, [EARLIER, fixtureRow('async-fault', 'native-async-fault')])
        const recovery = importHistory(page, [fixtureRow('native-recovered', 'native-recovery-after-abort', { favorite: false })])
        expect(await failure).toMatchObject({ type: 'error', payload: { error: { reason: 'history-failed' } } })
        expect(await recovery).toEqual(imported(counts(1)))
        expect(await serviceWorker.evaluate(() => (globalThis as typeof globalThis & { __limidE2EHistoryAbort: { nextDigest: string[] } }).__limidE2EHistoryAbort.nextDigest)).toEqual(['aborted'])
        const after = await storedHistory(serviceWorker)
        expect(after).toHaveLength(2)
        expect(after.find((row) => (row as HistoryItemV1).id === NUL_A.id)).toEqual(before[0])
        expect(after.some((row) => [EARLIER.id, 'async-fault'].includes((row as HistoryItemV1).id))).toBe(false)
    })

    test('rejects the different NUL unstarred identity at 5000 stars but still records the true current starred identity', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        test.setTimeout(120_000)
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openBackup(context, extensionId)
        await configureNulActions(page)
        await seedHistoryIdentities(serviceWorker, [NUL_A, ...Array.from({ length: 4999 }, (_, index) => fixtureRow(`capacity-${index}`, `Capacity star ${index}.`, { favorite: true }))])
        const before = await storedHistory(serviceWorker)
        expect(await importHistory(page, [NUL_B])).toEqual(imported(counts(0, 0, 0, 1)))
        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        const rejected = await translateIdentity(panel, payload(NUL_B))
        expect(rejected).toMatchObject({ type: 'translation.completed', payload: { historyWarning: 'history-capacity' } })
        expect(await storedHistory(serviceWorker)).toEqual(before)
        const saved = await translateIdentity(panel, payload(NUL_A))
        expect(saved).toMatchObject({ type: 'translation.completed', payload: { historyId: NUL_A.id } })
        const after = await storedHistory(serviceWorker)
        expect(after).toHaveLength(5000)
        expect(after.find((row) => (row as HistoryItemV1).id === NUL_A.id)).toMatchObject({ id: NUL_A.id, dedupeKey: NUL_A.dedupeKey, createdAt: 7, favorite: true, favoriteKey: 1 })
        expect(after.filter((row) => (row as HistoryItemV1).id !== NUL_A.id)).toEqual(before.filter((row) => (row as HistoryItemV1).id !== NUL_A.id))
        expect(server.requests).toHaveLength(2)
    })

    for (const layout of [
        { locale: 'en' as const, theme: 'light' as const, width: 1024 },
        { locale: 'en' as const, theme: 'dark' as const, width: 320 },
        { locale: 'zh-CN' as const, theme: 'light' as const, width: 320 },
        { locale: 'zh-CN' as const, theme: 'dark' as const, width: 1024 },
    ]) test(`presents ${layout.locale} ${layout.theme} ${layout.width} history identities and safe import failure`, async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: layout.locale, theme: layout.theme })
        const page = await openBackup(context, extensionId, layout.locale)
        await seedHistoryIdentities(serviceWorker, [NUL_A])
        await chooseHistoryFile(page, historyFile([NUL_B]))
        await expect(page.locator('[data-backup-history-result]')).toContainText(layout.locale === 'en' ? '1 added' : '新增 1 条')
        const rows = await listHistory(page)
        expect(rows).toEqual([{ ...NUL_B, dedupeKey: fixtureKey(NUL_B) }, publicRow(NUL_A)])
        const panel = await context.newPage()
        await panel.setViewportSize({ width: layout.width, height: 800 })
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await panel.getByRole('button', { name: layout.locale === 'en' ? 'History' : '历史记录', exact: true }).click()
        await expect(panel.locator('.history-item')).toHaveCount(2)
        const favorites = panel.getByRole('checkbox', { name: layout.locale === 'en' ? 'Starred only' : '仅星标', exact: true })
        await favorites.focus()
        await favorites.press('Space')
        await expect(panel.locator('.history-item')).toHaveCount(1)
        expect((await panel.locator('.history-item').allTextContents()).join(' ')).toContain(NUL_A.result)
        await favorites.press('Space')
        await expect(panel.locator('.history-item')).toHaveCount(2)
        await expect(favorites).not.toBeChecked()
        await expect(favorites).toBeFocused()
        const tag = `${layout.locale}-${layout.theme}-${layout.width}`
        await screenshot(panel, info, `history-${tag}.png`)
        // Wait for the mounted workbench's actual initial draft write before comparing the full session.
        await expect.poll(() => panel.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).some((key) => key.startsWith('workbench.window.')))).toBe(true)
        const before = await storedHistory(serviceWorker)
        const metadataBefore = await page.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null) }))
        await page.setViewportSize({ width: layout.width, height: 800 })
        const { favorite: _favorite, ...missing } = NUL_A
        const file = { ...historyFile([NUL_B]), history: [missing] }
        const input = page.locator('[data-backup-segment="import"] input[type="file"]')
        await chooseBackupFile(input, { name: 'history-invalid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
        const failure = page.locator('[data-backup-segment="import"] [role="alert"]')
        await expect(failure).toBeVisible()
        await expect(page.locator('[data-backup-summary]')).toHaveCount(0)
        expect(await storedHistory(serviceWorker)).toEqual(before)
        expect(await listHistory(page)).toHaveLength(2)
        expect(await page.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null) }))).toEqual(metadataBefore)
        await input.focus()
        await failure.scrollIntoViewIfNeeded()
        await screenshot(page, info, `import-failed-${tag}.png`)
        await chooseHistoryFile(page, historyFile([NUL_A, NUL_B]))
        await expect(page.getByRole('status').locator('[data-backup-results]')).toBeVisible()
        await expect(page.locator('[data-backup-history-result]')).toContainText(layout.locale === 'en' ? '0 added, 0 updated, 2 skipped' : '新增 0 条，更新 0 条，跳过 2 条')
        expect(await storedHistory(serviceWorker)).toEqual(before)
        expect(server.requests).toHaveLength(0)
    })
})
