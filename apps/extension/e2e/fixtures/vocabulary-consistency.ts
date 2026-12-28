import { chooseBackupFile } from './page-controls'
import { vocabularyResponseSchema, type VocabularyItemV1, type VocabularyRequest } from '@limid/contracts'
import { vocabularyImportResponseSchema, type BackupFileV1 } from '@limid/contracts/backup'
import type { BrowserContext, Page, Worker } from '@playwright/test'
import { expect } from './extension'
import { chooseGeneralGroup } from './options-navigation'

export type VocabularyReplyKind = 'list' | 'stats' | 'forget' | 'clear' | 'collect' | 'import' | 'review'
interface ReplyControl {
    hold(type: VocabularyReplyKind, match?: { query?: string; id?: string }): void
    release(type: VocabularyReplyKind): void
    cleanup(): void
    waiting: Partial<Record<VocabularyReplyKind, { message: unknown; response: unknown }>>
    events: { type: string; query?: string; id?: string; cursor?: { id: string; updatedAt: number } }[]
}
type TestGlobal = typeof globalThis & { __limidE2E: { vocabularyReplies: ReplyControl } }
export async function holdVocabularyReply(worker: Worker, type: VocabularyReplyKind, match: { query?: string; id?: string } = {}) {
    await worker.evaluate(({ type, match }) => { (globalThis as TestGlobal).__limidE2E.vocabularyReplies.hold(type, match) }, { type, match })
}
export async function waitVocabularyReply(worker: Worker, type: VocabularyReplyKind) {
    await expect.poll(() => worker.evaluate((type) => Boolean((globalThis as TestGlobal).__limidE2E.vocabularyReplies.waiting[type]), type)).toBe(true)
}
export async function releaseVocabularyReply(worker: Worker, type: VocabularyReplyKind) {
    await worker.evaluate((type) => { (globalThis as TestGlobal).__limidE2E.vocabularyReplies.release(type) }, type)
}
export async function vocabularyReplyEvents(worker: Worker) { return worker.evaluate(() => (globalThis as TestGlobal).__limidE2E.vocabularyReplies.events) }
export async function cleanupVocabulary(worker: Worker) {
    await worker.evaluate(() => {
        (globalThis as TestGlobal).__limidE2E.vocabularyReplies.cleanup()
        const temporary = globalThis as typeof globalThis & { __limidE2EVocabularySession?: { restore(): void }; __limidE2EVocabularyFault?: { restore(): void }; __limidE2EVocabularyLock?: { release(): void }; __limidE2EVocabularyDigest?: { restore(): void } }
        temporary.__limidE2EVocabularySession?.restore()
        temporary.__limidE2EVocabularyFault?.restore()
        temporary.__limidE2EVocabularyLock?.release()
        temporary.__limidE2EVocabularyDigest?.restore()
    })
}
export async function requestVocabulary(page: Page, request: VocabularyRequest) {
    return vocabularyResponseSchema.parse(await page.evaluate((request) => chrome.runtime.sendMessage(request), request))
}
export async function importVocabulary(page: Page, items: VocabularyItemV1[]) {
    return vocabularyImportResponseSchema.parse(await page.evaluate((items) => chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.import', payload: { items } }), items))
}
export async function chooseVocabularyFile(page: Page, file: BackupFileV1) {
    await chooseGeneralGroup(page, 'data')
    await chooseBackupFile(page.locator('[data-backup-segment="import"] input[type="file"]'), { name: 'vocabulary.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
    const summary = page.locator('[data-backup-summary]')
    await expect(summary).toBeVisible()
    await summary.getByRole('button', { name: /^(Import|导入)$/, exact: true }).click()
    await summary.getByRole('button', { name: /^(Import now|立即导入)$/, exact: true }).click()
}
export async function openVocabulary(context: BrowserContext, extensionId: string, locale: 'en' | 'zh-CN' = 'en') {
    const page = await context.newPage()
    await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    await page.getByRole('button', { name: locale === 'en' ? 'Vocabulary' : '生词本', exact: true }).click()
    await expect(page.locator('.vocabulary-panel')).toBeVisible()
    return page
}
export async function storedVocabulary(worker: Worker): Promise<VocabularyItemV1[]> {
    return worker.evaluate(async () => {
        const opening = indexedDB.open('limid', 3)
        opening.onupgradeneeded = () => opening.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Native vocabulary open failed')) })
        try {
            const transaction = db.transaction('vocabulary', 'readonly')
            const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error('Native read aborted')) })
            const request = transaction.objectStore('vocabulary').getAll()
            const rows = await new Promise<VocabularyItemV1[]>((resolve, reject) => { request.onsuccess = () => resolve(request.result as VocabularyItemV1[]); request.onerror = () => reject(request.error ?? new Error('Native read failed')) })
            await done
            return rows
        } finally { db.close() }
    })
}
export async function blockVocabularySession(worker: Worker) {
    await worker.evaluate(() => {
        const temporary = globalThis as typeof globalThis & { __limidE2EVocabularySession?: { restore(): void } }
        if (temporary.__limidE2EVocabularySession) throw new Error('A session fixture is already installed')
        const original = chrome.storage.session.set.bind(chrome.storage.session)
        const replacement = (values: Record<string, unknown>) => 'vocabulary.revision' in values ? Promise.reject(new Error('isolated notification fault')) : original(values)
        chrome.storage.session.set = replacement
        temporary.__limidE2EVocabularySession = { restore() { chrome.storage.session.set = original; delete temporary.__limidE2EVocabularySession } }
    })
}
export async function installVocabularyFault(worker: Worker, operation: 'put' | 'delete' | 'clear' | 'count' | 'cursor', options: { term?: string; asynchronous?: boolean } = {}) {
    await worker.evaluate(({ operation, options }) => {
        const temporary = globalThis as typeof globalThis & { __limidE2EVocabularyFault?: { restore(): void; phase: string } }
        if (temporary.__limidE2EVocabularyFault) throw new Error('A native vocabulary fault is already installed')
        const prototype = operation === 'cursor' ? IDBIndex.prototype : IDBObjectStore.prototype
        const method = operation === 'cursor' ? 'openCursor' : operation
        const original = Reflect.get(prototype, method) as (this: IDBObjectStore | IDBIndex, ...args: unknown[]) => IDBRequest<unknown>
        const transactionOriginal = Reflect.get(IDBDatabase.prototype, 'transaction') as (this: IDBDatabase, ...args: unknown[]) => IDBTransaction
        // Observe terminal events before the repository installs its completion handler. Chromium checkpoints microtasks between callbacks.
        const observeTransaction = function (this: IDBDatabase, ...args: unknown[]) {
            const transaction = transactionOriginal.apply(this, args)
            if (transaction.mode === 'readwrite' && transaction.objectStoreNames.contains('vocabulary')) {
                transaction.addEventListener('abort', () => { if (control.phase === 'request-failed') control.phase = 'aborted' }, { once: true })
            }
            return transaction
        }
        const control = { phase: 'armed', restore() {
            Reflect.set(prototype, method, original)
            if (Reflect.get(IDBDatabase.prototype, 'transaction') === observeTransaction) Reflect.set(IDBDatabase.prototype, 'transaction', transactionOriginal)
            delete temporary.__limidE2EVocabularyFault
        } }
        temporary.__limidE2EVocabularyFault = control
        Reflect.set(IDBDatabase.prototype, 'transaction', observeTransaction)
        Reflect.set(prototype, method, function (this: IDBObjectStore | IDBIndex, ...args: unknown[]) {
            const store = this instanceof IDBObjectStore ? this : this.objectStore
            const value = args[0] as VocabularyItemV1 | undefined
            if (store.name === 'vocabulary' && control.phase === 'armed' && (operation !== 'count' || store.transaction.mode === 'readonly') && (!options.term || value?.term === options.term)) {
                control.phase = 'request-failed'
                if (options.asynchronous) {
                    // Native unique-index ConstraintError and abort, after earlier writes in the same batch.
                    const request = original.call(this, value)
                    const occupied = { ...value, id: 'test-native-conflict', dedupeKey: value?.dedupeKey }
                    original.call(this, occupied)
                    return request
                }
                throw new DOMException('isolated native request fault', 'QuotaExceededError')
            }
            return original.apply(this, args)
        })
    }, { operation, options })
}
export async function restoreVocabularyFault(worker: Worker) {
    await worker.evaluate(() => { (globalThis as typeof globalThis & { __limidE2EVocabularyFault?: { restore(): void } }).__limidE2EVocabularyFault?.restore() })
}
export async function watchVocabularyPorts(page: Page) {
    await page.evaluate(() => {
        const scope = window as typeof window & { testPortEvents?: string[]; testPort?: chrome.runtime.Port; testPortReady?: boolean }
        const events: string[] = []
        scope.testPortEvents = events
        scope.testPort = chrome.runtime.connect({ name: 'settings.v1' })
        scope.testPort.onMessage.addListener((message: { type?: string }) => { scope.testPortReady = true; if (message.type === 'vocabulary.changed') events.push(message.type) })
    })
    await expect.poll(() => page.evaluate(() => (window as typeof window & { testPortReady?: boolean }).testPortReady)).toBe(true)
}
export async function portEvents(page: Page) { return page.evaluate(() => (window as typeof window & { testPortEvents?: string[] }).testPortEvents ?? []) }
export async function vocabularyRevision(page: Page) { return page.evaluate(async () => (await chrome.storage.session.get('vocabulary.revision'))['vocabulary.revision']) }

/** A second native connection holds the store lock; replies remain free of artificial waits inside the Worker repository transaction. */
export async function holdVocabularyWriteLock(worker: Worker, rows: VocabularyItemV1[], operation: 'forget' | 'clear') {
    await worker.evaluate(async ({ rows, operation }) => {
        const temporary = globalThis as typeof globalThis & { __limidE2EVocabularyLock?: { phase: string; queued: boolean; release(): void } }
        const opening = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Lock open failed')) })
        const transaction = db.transaction('vocabulary', 'readwrite')
        const store = transaction.objectStore('vocabulary')
        let held = true
        const method = operation === 'forget' ? 'getKey' : 'count'
        const original = Reflect.get(IDBObjectStore.prototype, method) as (this: IDBObjectStore, ...args: unknown[]) => unknown
        const observe = function (this: IDBObjectStore, ...args: unknown[]) {
            if (this.name === 'vocabulary' && this.transaction.mode === 'readwrite' && this.transaction !== transaction) control.queued = true
            return original.apply(this, args)
        }
        const control = { phase: 'starting', queued: false, release() {
            held = false
            if (Reflect.get(IDBObjectStore.prototype, method) === observe) Reflect.set(IDBObjectStore.prototype, method, original)
        } }
        Reflect.set(IDBObjectStore.prototype, method, observe)
        temporary.__limidE2EVocabularyLock = control
        transaction.oncomplete = () => { control.phase = 'committed'; db.close() }
        transaction.onabort = () => { control.phase = 'aborted'; db.close() }
        for (const row of rows) store.add(row)
        const keepAlive = () => {
            const request = store.get('lock-keepalive')
            request.onsuccess = () => { control.phase = 'locked'; if (held) keepAlive() }
        }
        keepAlive()
    }, { rows, operation })
    await expect.poll(() => worker.evaluate(() => (globalThis as typeof globalThis & { __limidE2EVocabularyLock?: { phase: string } }).__limidE2EVocabularyLock?.phase)).toBe('locked')
}
export async function releaseVocabularyWriteLock(worker: Worker) {
    await worker.evaluate(() => { (globalThis as typeof globalThis & { __limidE2EVocabularyLock?: { release(): void } }).__limidE2EVocabularyLock?.release() })
}
