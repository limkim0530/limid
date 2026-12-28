import 'fake-indexeddb/auto'
import { MAX_VOCABULARY_TERM_CODE_POINTS as CONTRACT_LIMIT, VOCABULARY_REVIEW_SIZE, type NewVocabularyEntry, type VocabularyItemV1 } from '@limid/contracts'
import { isTranslationError, MAX_VOCABULARY_TERM_CODE_POINTS as CORE_LIMIT } from '@limid/core'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createDatabaseConnection, DATABASE_VERSION, HISTORY_STORE, promisify, VOCABULARY_STORE } from './indexeddb-database'
import { vocabularyKey } from '../../../test-utils/vocabulary-key'
import { createIndexedDbHistoryRepository } from './indexeddb-history-repository'
import { createIndexedDbVocabularyRepository, type IndexedDbVocabularyRepositoryOptions } from './indexeddb-vocabulary-repository'

const digest = (algorithm: 'SHA-256', data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> => webcrypto.subtle.digest(algorithm, data)

function setup(overrides: Partial<IndexedDbVocabularyRepositoryOptions> = {}) {
    let id = 0
    let clock = 1_000
    return createIndexedDbVocabularyRepository({ indexedDB: new IDBFactory(), createId: () => `v${++id}`, digest, now: () => ++clock, ...overrides })
}

const entry = (term: string, extra: Partial<NewVocabularyEntry> = {}): NewVocabularyEntry => ({
    term,
    description: `${term} explained`,
    sourceLanguage: 'auto',
    targetLanguage: 'zh-Hans',
    ...extra,
})

describe('IndexedDB database connection', () => {
    it('creates both stores at the current version and does not upgrade again on reopen', async () => {
        const factory = new IDBFactory()
        const connection = createDatabaseConnection({ indexedDB: factory })
        const db = await connection.open()
        expect(db.version).toBe(DATABASE_VERSION)
        expect([...db.objectStoreNames].sort()).toEqual([HISTORY_STORE, VOCABULARY_STORE])
        for (const name of [HISTORY_STORE, VOCABULARY_STORE]) {
            const store = db.transaction(name, 'readonly').objectStore(name)
            expect([...store.indexNames].sort()).toEqual(name === HISTORY_STORE ? ['dedupeKey', 'favorite_updatedAt_id', 'updatedAt_id'] : ['dedupeKey', 'updatedAt_id'])
            expect(store.index('dedupeKey').unique).toBe(true)
        }
        db.close()
        const again = await createDatabaseConnection({ indexedDB: factory }).open()
        expect(again.version).toBe(DATABASE_VERSION)
        expect([...again.objectStoreNames].sort()).toEqual([HISTORY_STORE, VOCABULARY_STORE])
    })

    it('shares one connection between history and vocabulary, each with its own queue', async () => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        const history = createIndexedDbHistoryRepository({ connection, digest })
        const vocabulary = createIndexedDbVocabularyRepository({ connection, digest })
        const [record, collected] = await Promise.all([
            history.record({ outputRenderingFormat: 'inherit' as const, text: 'hello', result: '你好', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'P', modelId: 'm', surface: 'workbench' }, { maxItems: 10 }),
            vocabulary.collect(entry('hello')),
        ])
        expect(record.text).toBe('hello')
        expect(collected.created).toBe(true)
        expect(await history.count()).toBe(1)
        expect(await vocabulary.count()).toBe(1)
        await history.clear()
        expect(await vocabulary.count()).toBe(1)
    })

    it('maps an open failure to STORAGE_FAILED for both repositories with a safe message', async () => {
        const broken = { open: () => { throw new Error('private disk path') } } as unknown as IDBFactory
        const connection = createDatabaseConnection({ indexedDB: broken })
        const history = createIndexedDbHistoryRepository({ connection, digest })
        const vocabulary = createIndexedDbVocabularyRepository({ connection, digest })
        for (const failure of [await history.count().catch((error: unknown) => error), await vocabulary.count().catch((error: unknown) => error)]) {
            if (!isTranslationError(failure)) throw new Error('Expected a TranslationError')
            expect(failure.code).toBe('STORAGE_FAILED')
            expect(failure.message).not.toContain('private disk path')
        }
    })
})

describe('IndexedDB vocabulary repository', () => {
    it.each(['forget', 'clear'] as const)('waits for %s commit and aborts synchronous request failures without losing any field', async (operation) => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        const repository = setup({ connection })
        const { item } = await repository.collect(entry('kept', { description: 'all original fields', sourceLanguage: 'en', targetLanguage: 'ja' }))
        await repository.review(item.id)
        const db = await connection.open()
        const physical = () => promisify(db.transaction(VOCABULARY_STORE).objectStore(VOCABULARY_STORE).getAll()) as Promise<VocabularyItemV1[]>
        const before = await physical()
        const method = operation === 'forget' ? 'delete' : 'clear'
        const fault = vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(() => { throw new DOMException('private', 'QuotaExceededError') })
        try {
            await expect(operation === 'forget' ? repository.forget(item.id) : repository.clear()).rejects.toMatchObject({ code: 'STORAGE_FAILED', reason: 'vocabulary-failed' })
            expect(await physical()).toEqual(before)
        } finally { fault.mockRestore() }
        let committed = false
        const transaction = db.transaction.bind(db)
        const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation((stores, mode, options) => {
            const next = transaction(stores, mode, options)
            if (mode === 'readwrite') next.addEventListener('complete', () => { committed = true })
            return next
        })
        try {
            expect(await (operation === 'forget' ? repository.forget(item.id) : repository.clear())).toBe(true)
            expect(committed).toBe(true)
            expect(await physical()).toEqual([])
        } finally { transactionSpy.mockRestore() }
    })
    it('uses primary-key existence for explicit deletion, including an unreadable stored row', async () => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        const repository = setup({ connection })
        const db = await connection.open()
        const transaction = db.transaction(VOCABULARY_STORE, 'readwrite')
        await promisify(transaction.objectStore(VOCABULARY_STORE).put({ id: 'malformed', dedupeKey: 'b'.repeat(64) }))
        expect(await repository.forget('malformed')).toBe(true)
        expect(await repository.forget('malformed')).toBe(false)
        expect(await repository.count()).toBe(0)
    })
    it('samples empty and small vocabularies without writing, shuffling even a partial round', async () => {
        const repository = setup({ random: () => 0 })
        expect(await repository.sample()).toEqual([])
        const saved = []
        for (const term of ['alpha', 'beta', 'gamma']) saved.push((await repository.collect(entry(term))).item)
        const sample = await repository.sample()
        expect(sample.map((item) => item.term)).toEqual(['beta', 'gamma', 'alpha'])
        expect([...sample].sort((a, b) => a.createdAt - b.createdAt)).toEqual(saved)
        expect(await repository.list({ limit: 10 })).toMatchObject({ items: [...saved].reverse() })
    })

    it('samples the whole store beyond the latest list page and ignores the search scan limit', async () => {
        const repository = setup({ random: () => 0.999999, scanLimit: 2 })
        for (let index = 0; index < 45; index += 1) await repository.collect(entry(`word${index}`))
        const sample = await repository.sample()
        expect(sample).toHaveLength(VOCABULARY_REVIEW_SIZE)
        expect(new Set(sample.map((item) => item.id)).size).toBe(VOCABULARY_REVIEW_SIZE)
        expect(sample.map((item) => item.term)).toEqual(Array.from({ length: VOCABULARY_REVIEW_SIZE }, (_, index) => `word${index}`))
        const firstPage = await repository.list({ limit: 30 })
        expect(sample.every((item) => !firstPage.items.some((listed) => listed.id === item.id))).toBe(true)
        expect(sample.every((item) => item.reviewCount === 0)).toBe(true)
    })

    it('can replace reservoir entries with words at the end of the store without duplicates', async () => {
        const repository = setup({ random: () => 0 })
        for (let index = 0; index < 35; index += 1) await repository.collect(entry(`word${index}`))
        const sample = await repository.sample()
        expect(sample).toHaveLength(VOCABULARY_REVIEW_SIZE)
        expect(new Set(sample.map((item) => item.id)).size).toBe(VOCABULARY_REVIEW_SIZE)
        expect(sample.some((item) => item.term === 'word34')).toBe(true)
    })

    it('records explicit reviews atomically by id and preserves the saved content', async () => {
        const repository = setup()
        const { item } = await repository.collect(entry('hello'))
        const results = await Promise.all(Array.from({ length: 8 }, () => repository.review(item.id)))
        expect(results.map((result) => result?.reviewCount)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
        expect(await repository.lookup('hello', 'auto')).toEqual({ ...item, reviewCount: 8, updatedAt: results[7]!.updatedAt })
        expect((await repository.touch('hello', 'auto'))?.reviewCount).toBe(9)
        expect(await repository.count()).toBe(1)
    })

    it('does not recreate a deleted word or review a new copy with the same spelling', async () => {
        const repository = setup()
        const { item } = await repository.collect(entry('hello'))
        await repository.forget(item.id)
        const replacement = await repository.collect(entry('hello', { description: 'new explanation' }))
        expect(await repository.review(item.id)).toBeUndefined()
        expect(await repository.lookup('hello', 'auto')).toEqual(replacement.item)
        await repository.clear()
        expect(await repository.review(replacement.item.id)).toBeUndefined()
        expect(await repository.count()).toBe(0)
    })

    it('persists reviews and serializes read/write transactions across repository instances', async () => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        const first = setup({ connection })
        const second = setup({ connection })
        const { item } = await first.collect(entry('hello'))
        await Promise.all([first.review(item.id), second.review(item.id)])
        expect((await second.lookup('hello', 'auto'))?.reviewCount).toBe(2)
        const reopened = setup({ connection })
        expect((await reopened.sample())[0]).toMatchObject({ id: item.id, reviewCount: 2 })
    })

    it('keeps the term limit equal to the Core rule', () => {
        expect(CONTRACT_LIMIT).toBe(CORE_LIMIT)
    })

    it('collects idempotently: same spelling in any case or spacing is one entry', async () => {
        const repository = setup()
        const first = await repository.collect(entry('Serendipity'))
        expect(first).toMatchObject({ created: true, item: { term: 'Serendipity', reviewCount: 0, description: 'Serendipity explained' } })
        expect(first.item.dedupeKey).toMatch(/^[0-9a-f]{64}$/)
        const second = await repository.collect(entry('  serendipity ', { description: 'new text', targetLanguage: 'ja' }))
        expect(second.created).toBe(false)
        expect(second.item.id).toBe(first.item.id)
        expect(second.item.createdAt).toBe(first.item.createdAt)
        expect(second.item.updatedAt).toBeGreaterThan(first.item.updatedAt)
        expect(second.item).toMatchObject({ term: 'serendipity', description: 'new text', targetLanguage: 'ja', reviewCount: 0 })
        expect(await repository.count()).toBe(1)
        const phrase = await repository.collect(entry('ice   cream'))
        expect(phrase.item.term).toBe('ice cream')
        expect(await repository.count()).toBe(2)
    })

    it('keeps the same spelling in two languages as separate entries for every operation', async () => {
        const repository = setup()
        const { item: english } = await repository.collect(entry('Gift', { description: 'present', sourceLanguage: 'en' }))
        const { item: german, created } = await repository.collect(entry('Gift', { description: 'poison', sourceLanguage: 'de' }))
        expect(created).toBe(true)
        expect(english.dedupeKey).toBe(vocabularyKey('gift', 'en'))
        expect(german.dedupeKey).toBe(vocabularyKey('gift', 'de'))
        expect(await repository.lookup('gift', 'en')).toEqual(english)
        expect(await repository.lookup('gift', 'de')).toEqual(german)
        expect(await repository.lookup('gift', 'auto')).toBeUndefined()
        expect(await repository.touch('gift', 'de')).toMatchObject({ id: german.id, reviewCount: 1 })
        expect(await repository.lookup('gift', 'en')).toEqual(english)
        expect(await repository.collect(entry('gift', { description: 'a present', sourceLanguage: 'en' }))).toMatchObject({ created: false, item: { id: english.id, description: 'a present' } })
        expect(await repository.lookup('gift', 'de')).toMatchObject({ description: 'poison', reviewCount: 1 })
        expect(await repository.forget(german.id)).toBe(true)
        expect(await repository.lookup('gift', 'de')).toBeUndefined()
        expect(await repository.lookup('gift', 'en')).toMatchObject({ id: english.id })
    })

    it('treats regional and writing variants as one language and an undetermined language as its own', async () => {
        const repository = setup()
        const { item } = await repository.collect(entry('colour', { sourceLanguage: 'en-GB' }))
        expect(await repository.collect(entry('colour', { sourceLanguage: 'en' }))).toMatchObject({ created: false, item: { id: item.id, sourceLanguage: 'en' } })
        await repository.collect(entry('設備', { sourceLanguage: 'zh-Hant' }))
        expect(await repository.lookup('設備', 'zh-Hans')).toBeDefined()
        expect(await repository.lookup('設備', 'ja')).toBeUndefined()
        expect((await repository.collect(entry('colour', { sourceLanguage: 'auto' }))).created).toBe(true)
        expect(await repository.count()).toBe(3)
    })

    it('rejects text that is not a collectable term without writing', async () => {
        const repository = setup()
        for (const term of ['line one\nline two', 'x'.repeat(CORE_LIMIT + 1)]) {
            const failure = await repository.collect(entry(term)).catch((error: unknown) => error)
            if (!isTranslationError(failure)) throw new Error('Expected a TranslationError')
            expect(failure.code).toBe('CONFIG_INVALID')
        }
        expect(await repository.count()).toBe(0)
    })

    it('looks terms up by normalised spelling and touches only saved terms', async () => {
        const repository = setup()
        expect(await repository.lookup('hello', 'auto')).toBeUndefined()
        expect(await repository.touch('hello', 'auto')).toBeUndefined()
        const { item } = await repository.collect(entry('hello'))
        expect((await repository.lookup('  HELLO ', 'auto'))?.id).toBe(item.id)
        const touched = await repository.touch('Hello', 'auto')
        expect(touched).toMatchObject({ id: item.id, reviewCount: 1, description: 'hello explained' })
        expect(touched!.updatedAt).toBeGreaterThan(item.updatedAt)
        expect((await repository.touch('hello', 'auto'))?.reviewCount).toBe(2)
        expect((await repository.lookup('hello', 'auto'))?.reviewCount).toBe(2)
        // Re-collecting keeps the review count.
        expect((await repository.collect(entry('hello'))).item.reviewCount).toBe(2)
        expect(await repository.lookup('a\nb', 'auto')).toBeUndefined()
    })

    it('refuses new entries beyond the limit but still updates existing ones', async () => {
        const repository = setup({ maxItems: 2 })
        await repository.collect(entry('one'))
        await repository.collect(entry('two'))
        const failure = await repository.collect(entry('three')).catch((error: unknown) => error)
        if (!isTranslationError(failure)) throw new Error('Expected a TranslationError')
        expect(failure.code).toBe('STORAGE_FAILED')
        expect(failure.retryable).toBe(false)
        expect(failure.message).toContain('full')
        expect(await repository.count()).toBe(2)
        expect((await repository.collect(entry('one', { description: 'again' }))).item.description).toBe('again')
        await repository.forget((await repository.lookup('two', 'auto'))!.id)
        expect((await repository.collect(entry('three'))).created).toBe(true)
    })

    it('pages newest-first through a cursor and searches term and description', async () => {
        const repository = setup({ scanLimit: 2 })
        for (const term of ['alpha', 'beta', 'gamma', 'delta']) {
            await repository.collect(entry(term, { description: term === 'gamma' ? 'contains ALPHA too' : `${term} explained` }))
        }
        const first = await repository.list({ limit: 3 })
        expect(first.items.map((item) => item.term)).toEqual(['delta', 'gamma', 'beta'])
        const second = await repository.list({ limit: 3, cursor: first.nextCursor! })
        expect(second.items.map((item) => item.term)).toEqual(['alpha'])
        expect(second.nextCursor).toBeUndefined()
        const search = await repository.list({ limit: 10, query: ' alpha ' })
        expect(search.items.map((item) => item.term)).toEqual(['gamma'])
        expect(search.truncated).toBe(true)
        const rest = await repository.list({ limit: 10, query: 'alpha', cursor: search.nextCursor! })
        expect(rest.items.map((item) => item.term)).toEqual(['alpha'])
        expect(rest.truncated).toBe(false)
        // Touching moves the entry to the front.
        await repository.touch('beta', 'auto')
        expect((await repository.list({ limit: 1 })).items[0]?.term).toBe('beta')
    })

    it('forgets one entry, ignores unknown ids and clears everything', async () => {
        const repository = setup()
        const kept = await repository.collect(entry('keep'))
        const gone = await repository.collect(entry('gone'))
        expect(await repository.forget(gone.item.id)).toBe(true)
        expect(await repository.forget('unknown')).toBe(false)
        expect((await repository.list({ limit: 10 })).items.map((item) => item.id)).toEqual([kept.item.id])
        expect(await repository.clear()).toBe(true)
        expect(await repository.count()).toBe(0)
        expect(await repository.clear()).toBe(false)
    })

    it('serialises concurrent collects so the same term cannot race into two rows', async () => {
        const repository = setup()
        const [a, b, c] = await Promise.all([repository.collect(entry('same')), repository.collect(entry('Same')), repository.collect(entry('other'))])
        expect(a.item.id).toBe(b.item.id)
        expect([a.created, b.created]).toEqual([true, false])
        expect(c.item.id).not.toBe(a.item.id)
        expect(await repository.count()).toBe(2)
    })
})

describe('IndexedDB vocabulary import', () => {
    const stored = (term: string, extra: Partial<VocabularyItemV1> = {}): VocabularyItemV1 => ({
        schemaVersion: 1, id: `file-${term}`, dedupeKey: 'f'.repeat(64), createdAt: 500, updatedAt: 600, reviewCount: 0, ...entry(term), ...extra,
    })

    it('adds new terms with their file ids, re-normalises and re-keys them, and is idempotent on a second import', async () => {
        const repository = setup()
        const items = [stored('alpha'), stored('  Beta   gamma '), stored('delta')]
        expect(await repository.importMany(items)).toEqual({ added: 3, updated: 0, skipped: 0, overflow: 0 })
        expect((await repository.lookup('beta gamma', 'auto'))).toMatchObject({ id: 'file-  Beta   gamma ', term: 'Beta gamma' })
        expect((await repository.lookup('alpha', 'auto'))?.dedupeKey).not.toBe('f'.repeat(64))
        expect(await repository.importMany(items)).toEqual({ added: 0, updated: 0, skipped: 3, overflow: 0 })
        expect(await repository.count()).toBe(3)
    })

    it('replaces a stored term only with a newer copy, keeping the stored id, the earlier createdAt and the larger review count', async () => {
        const repository = setup()
        const { item: existing } = await repository.collect(entry('same', { description: 'stored' }))
        await repository.touch('same', 'auto')
        await repository.touch('same', 'auto')
        const touched = (await repository.lookup('same', 'auto'))!
        expect(touched.reviewCount).toBe(2)
        const older = stored('Same', { description: 'older', updatedAt: touched.updatedAt - 1, reviewCount: 9 })
        const newer = stored('SAME', { description: 'newer', createdAt: 9_000, updatedAt: touched.updatedAt + 1, reviewCount: 1, targetLanguage: 'ja' })
        expect(await repository.importMany([older])).toEqual({ added: 0, updated: 0, skipped: 1, overflow: 0 })
        expect((await repository.lookup('same', 'auto'))).toMatchObject({ description: 'stored', reviewCount: 2 })
        expect(await repository.importMany([newer])).toEqual({ added: 0, updated: 1, skipped: 0, overflow: 0 })
        expect((await repository.lookup('same', 'auto'))).toMatchObject({ id: existing.id, term: 'SAME', description: 'newer', targetLanguage: 'ja', reviewCount: 2, createdAt: existing.createdAt, updatedAt: touched.updatedAt + 1 })
        expect(await repository.count()).toBe(1)
    })

    it('imports the same spelling in two languages separately and updates only the matching one', async () => {
        const repository = setup()
        const english = stored('Gift', { id: 'en', sourceLanguage: 'en', description: 'present' }), german = stored('Gift', { id: 'de', sourceLanguage: 'de', description: 'poison' })
        expect(await repository.importMany([english, german])).toEqual({ added: 2, updated: 0, skipped: 0, overflow: 0 })
        const exported = (await repository.list({ limit: 10 })).items
        expect(await repository.importMany([{ ...german, description: 'toxin', updatedAt: 700 }])).toEqual({ added: 0, updated: 1, skipped: 0, overflow: 0 })
        expect(await repository.lookup('gift', 'en')).toMatchObject({ id: 'en', description: 'present' })
        expect(await repository.lookup('gift', 'de')).toMatchObject({ id: 'de', description: 'toxin' })
        await repository.clear()
        expect(await repository.importMany(exported)).toEqual({ added: 2, updated: 0, skipped: 0, overflow: 0 })
        expect((await repository.list({ limit: 10 })).items).toEqual(exported)
        expect(await repository.importMany(exported)).toEqual({ added: 0, updated: 0, skipped: 2, overflow: 0 })
    })

    it('gives a term a fresh id when its file id belongs to a different term', async () => {
        const repository = setup()
        const { item: first } = await repository.collect(entry('first'))
        expect(await repository.importMany([stored('second', { id: first.id })])).toEqual({ added: 1, updated: 0, skipped: 0, overflow: 0 })
        expect((await repository.lookup('second', 'auto'))?.id).toMatch(/^v\d+$/)
        expect((await repository.lookup('first', 'auto'))?.id).toBe(first.id)
    })

    it('skips uncollectable terms without stopping, and counts the rest as overflow once the limit is reached', async () => {
        const repository = setup({ maxItems: 2 })
        const items = [stored('a\nb'), stored('one'), stored('x'.repeat(CORE_LIMIT + 1)), stored('two'), stored('three')]
        expect(await repository.importMany(items)).toEqual({ added: 2, updated: 0, skipped: 2, overflow: 1 })
        expect(await repository.count()).toBe(2)
        // A newer copy of a stored term still updates while the store is full.
        expect(await repository.importMany([stored('one', { description: 'again', updatedAt: 9_999 })])).toEqual({ added: 0, updated: 1, skipped: 0, overflow: 0 })
        expect((await repository.lookup('one', 'auto'))?.description).toBe('again')
    })

    it('writes nothing from a batch whose entry fails the schema, and reports STORAGE_FAILED', async () => {
        const repository = setup()
        await repository.collect(entry('kept'))
        const failure = await repository.importMany([stored('fine'), stored('bad', { reviewCount: -1 })]).catch((error: unknown) => error)
        if (!isTranslationError(failure)) throw new Error('Expected a TranslationError')
        expect(failure.code).toBe('STORAGE_FAILED')
        expect(failure.reason).toBe('vocabulary-failed')
        expect(await repository.count()).toBe(1)
        expect(await repository.importMany([stored('fine')])).toEqual({ added: 1, updated: 0, skipped: 0, overflow: 0 })
    })

    it('waits for a real asynchronous constraint abort before the next queued digest and preserves every stored field', async () => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        let phase = 'idle'
        const phases: string[] = []
        const repository = setup({ connection, digest: (algorithm, data) => { phases.push(phase); return digest(algorithm, data) } })
        await repository.importMany([stored('kept', { reviewCount: 7, description: 'original', sourceLanguage: 'en', targetLanguage: 'ja' })])
        const db = await connection.open()
        const physical = async () => promisify(db.transaction(VOCABULARY_STORE).objectStore(VOCABULARY_STORE).getAll()) as Promise<VocabularyItemV1[]>
        const before = await physical()
        const original = Reflect.get(IDBObjectStore.prototype, 'put')
        const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: VocabularyItemV1) {
            if (this.name === VOCABULARY_STORE && value.term === 'bad') {
                const request = original.call(this, { ...value, dedupeKey: before[0]!.dedupeKey })
                request.addEventListener('error', () => { phase = 'request-failed' })
                this.transaction.addEventListener('abort', () => { phase = 'aborted' }, { once: true })
                return request
            }
            return original.call(this, value)
        })
        try {
            phase = 'writing'
            phases.length = 0
            const failed = repository.importMany([stored('first'), stored('bad')]).catch((error: unknown) => error)
            const next = repository.collect(entry('after'))
            expect(await failed).toMatchObject({ code: 'STORAGE_FAILED', reason: 'vocabulary-failed' })
            const saved = await next
            expect(phases).toEqual(['writing', 'writing', 'aborted'])
            const reopened = await connection.open()
            const rows = await promisify(reopened.transaction(VOCABULARY_STORE).objectStore(VOCABULARY_STORE).getAll()) as VocabularyItemV1[]
            expect(rows.filter((item) => item.id !== saved.item.id)).toEqual(before)
            expect(rows.find((item) => item.id === saved.item.id)).toEqual(saved.item)
        } finally { put.mockRestore() }
    })
})

describe('the word list for marking saved words', () => {
    const imported = (index: number): VocabularyItemV1 => ({
        schemaVersion: 1, id: `id-${index}`, dedupeKey: 'f'.repeat(64), term: `word ${index}`, description: 'explained', sourceLanguage: 'en', targetLanguage: 'ja', createdAt: 1, updatedAt: 1, reviewCount: 0,
    })
    it('holds every term with its language and nothing else, also beyond one read page', async () => {
        const repository = setup()
        expect(await repository.words()).toEqual([])
        await repository.importMany(Array.from({ length: 1_001 }, (_, index) => imported(index)))
        const words = await repository.words()
        expect(new Set(words.map(({ term }) => term)).size).toBe(1_001)
        expect(words).toContainEqual({ term: 'word 1000', sourceLanguage: 'en' })
    })
    it('is read once and again only after words were added or removed', async () => {
        const onWordsChanged = vi.fn()
        const repository = setup({ onWordsChanged })
        const changes = async (operation: () => Promise<unknown>): Promise<boolean> => {
            const before = await repository.words(), calls = onWordsChanged.mock.calls.length
            await operation()
            const changed = await repository.words() !== before
            expect(onWordsChanged.mock.calls.length - calls).toBe(changed ? 1 : 0)
            return changed
        }
        expect(await changes(() => repository.collect(entry('hello', { sourceLanguage: 'en' })))).toBe(true)
        const id = (await repository.lookup('hello', 'en'))!.id
        expect(await changes(() => repository.collect(entry('Hello', { sourceLanguage: 'en-GB' })))).toBe(false)
        expect(await changes(() => repository.touch('hello', 'en'))).toBe(false)
        expect(await changes(() => repository.review(id))).toBe(false)
        expect(await changes(() => repository.forget('missing'))).toBe(false)
        expect(await changes(() => repository.importMany([imported(1)]))).toBe(true)
        expect(await changes(() => repository.importMany([{ ...imported(1), updatedAt: 9 }]))).toBe(false)
        expect(await changes(() => repository.forget(id))).toBe(true)
        expect(await repository.words()).toEqual([{ term: 'word 1', sourceLanguage: 'en' }])
        expect(await changes(() => repository.clear())).toBe(true)
        expect(await changes(() => repository.clear())).toBe(false)
        expect(await repository.words()).toEqual([])
    })
    it('keeps a committed write when the listener fails, and the list when a write fails', async () => {
        const repository = setup({ maxItems: 1, onWordsChanged: () => { throw new Error('listener') } })
        expect(await repository.collect(entry('one'))).toMatchObject({ created: true })
        const words = await repository.words()
        await expect(repository.collect(entry('two'))).rejects.toMatchObject({ reason: 'vocabulary-full' })
        expect(await repository.words()).toBe(words)
    })
})
