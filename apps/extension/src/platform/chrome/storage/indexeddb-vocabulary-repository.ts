import {
    MAX_VOCABULARY_ITEMS,
    vocabularyItemV1Schema,
    vocabularyGenerationWordsSchema,
    type VocabularyGenerationWord,
    type NewVocabularyEntry,
    type VocabularyCursor,
    type VocabularyImportResult,
    type VocabularyItemV1,
    type VocabularyListQuery,
    type VocabularyPage,
    VOCABULARY_SCAN_LIMIT,
    VOCABULARY_REVIEW_SIZE,
} from '@limid/contracts'
import { primaryLanguage } from '@limid/contracts/language-code'
import { isCollectableTerm, normalizeTerm, TranslationError } from '@limid/core'
import { addVocabularyGenerationWord, type VocabularyGenerationCandidate } from '@limid/core/vocabulary-generation'
import type { VocabularyWord } from '@limid/core/vocabulary-match'
import {
    BY_DEDUPE_INDEX, BY_UPDATED_INDEX, completion, createDatabaseConnection, promisify, sha256Hex, VOCABULARY_STORE, walkCursor,
    type DatabaseConnection, type DigestLike, type ExclusiveWrites,
} from './indexeddb-database'

/**
 * Narrow port for the vocabulary. The Service Worker owns the only
 * implementation; pages and the Quick UI go through `vocabulary.v1` messages.
 */
export interface VocabularyRepository {
    /** Save a term, or refresh the saved entry with the same dedupe key. */
    collect(entry: NewVocabularyEntry): Promise<{ item: VocabularyItemV1; created: boolean }>
    lookup(term: string, sourceLanguage: string): Promise<VocabularyItemV1 | undefined>
    /** Bump `reviewCount` when the term is already saved in this language; no-op otherwise. */
    touch(term: string, sourceLanguage: string): Promise<VocabularyItemV1 | undefined>
    /** Uniform sample from the whole store, in random order; never records a review. */
    sample(): Promise<VocabularyItemV1[]>
    /** Whole-store review-count ranking; only ten small read-only projections. */
    generationWords(): Promise<VocabularyGenerationWord[]>
    /** Record an explicit review of this id; a deleted id stays deleted. */
    review(id: string): Promise<VocabularyItemV1 | undefined>
    /**
     * Merge one backup batch in a single transaction: terms are re-normalised and re-keyed, a stored entry with the
     * same key is replaced only by a newer copy (keeping the larger review count), uncollectable terms count as
     * skipped, and once the store is full the rest is counted as `overflow`.
     */
    importMany(items: VocabularyItemV1[]): Promise<VocabularyImportResult>
    list(query: VocabularyListQuery): Promise<VocabularyPage>
    count(): Promise<number>
    /**
     * Every saved term with its language, for marking words in pages. Kept in memory until the
     * set of words changes, so the same list object means the same words.
     */
    words(): Promise<readonly VocabularyWord[]>
    /** True only when the same completed write transaction deleted a primary key. */
    forget(id: string): Promise<boolean>
    /** True only when the same completed write transaction cleared a nonempty store. */
    clear(): Promise<boolean>
}

/** Upper bound of entries examined by one search page. */
export const DEFAULT_VOCABULARY_SCAN_LIMIT = VOCABULARY_SCAN_LIMIT

export interface IndexedDbVocabularyRepositoryOptions {
    connection?: DatabaseConnection
    indexedDB?: IDBFactory
    databaseName?: string
    createId?: () => string
    digest?: DigestLike
    now?: () => number
    scanLimit?: number
    maxItems?: number
    /** Random source in [0, 1); injectable for deterministic sampling tests. */
    random?: () => number
    /** Words were added or removed by a committed write; not called for refreshed entries or review counts. */
    onWordsChanged?: () => void
}

/** Entries read at once for the word list; explanations are dropped before the next page is read. */
const WORDS_PAGE_SIZE = 500

/**
 * Same spelling in any case and the same source language: one entry. Regional and writing variants are
 * one language; `auto` is its own bucket for words whose language stayed unknown.
 */
export function vocabularyDedupeKey(term: string, sourceLanguage: string, digest?: DigestLike): Promise<string> {
    return sha256Hex(JSON.stringify(['limid.vocabulary-key', 2, primaryLanguage(sourceLanguage), normalizeTerm(term).toLowerCase()]), digest)
}

function readItem(value: unknown): VocabularyItemV1 | undefined {
    if (typeof value !== 'object' || value === null) return undefined
    const candidate = value as { id?: unknown; updatedAt?: unknown; term?: unknown }
    if (typeof candidate.id !== 'string' || typeof candidate.updatedAt !== 'number' || typeof candidate.term !== 'string') return undefined
    return value as VocabularyItemV1
}

function matches(item: VocabularyItemV1, needle: string): boolean {
    return item.term.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle)
}

/** A request error precedes abort; no queued operation may start until the write reaches its terminal event. */
async function write<T>(db: IDBDatabase, operation: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    const transaction = db.transaction(VOCABULARY_STORE, 'readwrite')
    const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(transaction.error ?? new Error('Vocabulary transaction aborted'))
    })
    void done.catch(() => undefined)
    try {
        const result = await operation(transaction.objectStore(VOCABULARY_STORE))
        await done
        return result
    } catch (error) {
        try { transaction.abort() } catch { /* Already completed or aborting. */ }
        await done.catch(() => undefined)
        throw error
    }
}

export function createIndexedDbVocabularyRepository(options: IndexedDbVocabularyRepositoryOptions = {}): VocabularyRepository & ExclusiveWrites {
    const connection = options.connection ?? createDatabaseConnection({
        ...(options.indexedDB ? { indexedDB: options.indexedDB } : {}),
        ...(options.databaseName ? { databaseName: options.databaseName } : {}),
    })
    const createId = options.createId ?? (() => crypto.randomUUID())
    const now = options.now ?? Date.now
    const scanLimit = options.scanLimit ?? DEFAULT_VOCABULARY_SCAN_LIMIT
    const maxItems = options.maxItems ?? MAX_VOCABULARY_ITEMS
    const random = options.random ?? Math.random
    let tail: Promise<unknown> = Promise.resolve()
    /** Read and dropped only inside `run`, so a list read before a write can never be stored after it. */
    let knownWords: readonly VocabularyWord[] | undefined
    const wordsChanged = (): void => {
        knownWords = undefined
        try { options.onWordsChanged?.() } catch { /* The write is committed; a failing listener cannot undo it. */ }
    }

    const run = <T>(message: string, operation: () => Promise<T>): Promise<T> => {
        const result = tail.then(operation).catch((cause: unknown) => {
            throw cause instanceof TranslationError ? cause : new TranslationError('STORAGE_FAILED', message, { cause, reason: 'vocabulary-failed' })
        })
        tail = result.then(() => undefined, () => undefined)
        return result
    }

    /** The digest is async and not an IDB request, so it must run before the transaction opens. */
    const findByKey = async (store: IDBObjectStore, dedupeKey: string): Promise<VocabularyItemV1 | undefined> =>
        readItem(await promisify(store.index(BY_DEDUPE_INDEX).get(dedupeKey)))

    return {
        collect: (entry) => run('The word could not be saved.', async () => {
            if (!isCollectableTerm(entry.term)) {
                throw new TranslationError('CONFIG_INVALID', 'Only words and short phrases can be saved.', { reason: 'vocabulary-term-invalid' })
            }
            const term = normalizeTerm(entry.term)
            const dedupeKey = await vocabularyDedupeKey(term, entry.sourceLanguage, options.digest)
            const db = await connection.open()
            const saved = await write(db, async (store) => {
                const existing = await findByKey(store, dedupeKey)
                if (!existing && (await promisify(store.count())) >= maxItems) {
                    throw new TranslationError('STORAGE_FAILED', `The vocabulary is full (${maxItems.toLocaleString()} entries). Delete some entries to save more.`, { retryable: false, reason: 'vocabulary-full' })
                }
                const timestamp = now()
                const item = vocabularyItemV1Schema.parse({
                    schemaVersion: 1,
                    id: existing?.id ?? createId(),
                    dedupeKey,
                    term,
                    description: entry.description,
                    sourceLanguage: entry.sourceLanguage,
                    targetLanguage: entry.targetLanguage,
                    createdAt: existing?.createdAt ?? timestamp,
                    updatedAt: timestamp,
                    reviewCount: existing?.reviewCount ?? 0,
                })
                await promisify(store.put(item))
                return { item, created: existing === undefined }
            })
            if (saved.created) wordsChanged()
            return saved
        }),

        importMany: (items) => run('The vocabulary could not be imported.', async () => {
            // Terms are re-normalised and re-keyed from the entry text, never trusted from the file; the digest runs before the transaction opens.
            const keyed = await Promise.all(items.map(async (item) => {
                if (!isCollectableTerm(item.term)) return { item, term: undefined, dedupeKey: undefined }
                const term = normalizeTerm(item.term)
                return { item, term, dedupeKey: await vocabularyDedupeKey(term, item.sourceLanguage, options.digest) }
            }))
            const db = await connection.open()
            const imported = await write(db, async (store) => {
                const result: VocabularyImportResult = { added: 0, updated: 0, skipped: 0, overflow: 0 }
                let count = await promisify(store.count())
                for (const { item, term, dedupeKey } of keyed) {
                    if (term === undefined || dedupeKey === undefined) {
                        result.skipped += 1
                        continue
                    }
                    const existing = await findByKey(store, dedupeKey)
                    if (existing) {
                        // Only a newer copy replaces the stored one; the stored id stays so open UIs keep their references.
                        if (item.updatedAt <= existing.updatedAt) {
                            result.skipped += 1
                            continue
                        }
                        await promisify(store.put(vocabularyItemV1Schema.parse({
                            ...item, id: existing.id, dedupeKey, term,
                            createdAt: Math.min(existing.createdAt, item.createdAt), reviewCount: Math.max(existing.reviewCount, item.reviewCount),
                        })))
                        result.updated += 1
                        continue
                    }
                    if (count >= maxItems) {
                        result.overflow += 1
                        continue
                    }
                    // The file's id is kept so a repeated import stays idempotent, unless another entry already owns it.
                    const taken = readItem(await promisify(store.get(item.id)))
                    await promisify(store.put(vocabularyItemV1Schema.parse({ ...item, id: taken ? createId() : item.id, dedupeKey, term })))
                    count += 1
                    result.added += 1
                }
                return result
            })
            if (imported.added > 0) wordsChanged()
            return imported
        }),

        lookup: (term, sourceLanguage) => run('The vocabulary could not be read.', async () => {
            if (!isCollectableTerm(term)) return undefined
            const dedupeKey = await vocabularyDedupeKey(term, sourceLanguage, options.digest)
            const db = await connection.open()
            return findByKey(db.transaction(VOCABULARY_STORE, 'readonly').objectStore(VOCABULARY_STORE), dedupeKey)
        }),

        touch: (term, sourceLanguage) => run('The vocabulary could not be updated.', async () => {
            if (!isCollectableTerm(term)) return undefined
            const dedupeKey = await vocabularyDedupeKey(term, sourceLanguage, options.digest)
            const db = await connection.open()
            return write(db, async (store) => {
                const existing = await findByKey(store, dedupeKey)
                if (!existing) return undefined
                const item: VocabularyItemV1 = { ...existing, reviewCount: existing.reviewCount + 1, updatedAt: now() }
                await promisify(store.put(item))
                return item
            })
        }),

        sample: () => run('The vocabulary could not be read.', async () => {
            const db = await connection.open()
            const transaction = db.transaction(VOCABULARY_STORE, 'readonly')
            const done = completion(transaction)
            const items: VocabularyItemV1[] = []
            let seen = 0
            // Reservoir sampling gives every stored word the same chance, including words beyond the first list page.
            await walkCursor(transaction.objectStore(VOCABULARY_STORE).index(BY_UPDATED_INDEX).openCursor(), (cursor) => {
                const item = readItem(cursor.value)
                if (!item) return true
                seen += 1
                if (items.length < VOCABULARY_REVIEW_SIZE) items.push(item)
                else {
                    const slot = Math.floor(random() * seen)
                    if (slot < VOCABULARY_REVIEW_SIZE) items[slot] = item
                }
                return true
            })
            await done
            // A reservoir is a random set, but its order needs a separate shuffle (also for vocabularies under ten words).
            for (let index = items.length - 1; index > 0; index -= 1) {
                const slot = Math.floor(random() * (index + 1))
                const current = items[index]
                const replacement = items[slot]
                if (current && replacement) {
                    items[index] = replacement
                    items[slot] = current
                }
            }
            return items
        }),

        generationWords: () => run('The writing vocabulary could not be read.', async () => {
            const db = await connection.open()
            const transaction = db.transaction(VOCABULARY_STORE, 'readonly')
            const done = new Promise<void>((resolve, reject) => {
                transaction.oncomplete = () => resolve()
                transaction.onabort = () => reject(transaction.error ?? new Error('Vocabulary read aborted'))
                // Do not let this read's errors close the shared connection via db.onerror.
                transaction.onerror = (event) => { event.stopPropagation() }
            })
            void done.catch(() => undefined)
            const top: VocabularyGenerationCandidate[] = []
            let seen = 0
            try {
                await new Promise<void>((resolve, reject) => {
                    const request = transaction.objectStore(VOCABULARY_STORE).index(BY_UPDATED_INDEX).openCursor()
                    request.onerror = (event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        reject(request.error ?? new Error('Vocabulary cursor failed'))
                    }
                    request.onsuccess = () => {
                        try {
                            const cursor = request.result
                            if (!cursor) { resolve(); return }
                            seen += 1
                            if (seen > MAX_VOCABULARY_ITEMS) throw new Error('Vocabulary exceeds current capacity')
                            const item = vocabularyItemV1Schema.parse(cursor.value)
                            if (item.id !== cursor.primaryKey || item.term !== normalizeTerm(item.term)) throw new Error('Invalid current vocabulary row')
                            addVocabularyGenerationWord(top, item)
                            cursor.continue()
                        } catch (error) { reject(error instanceof Error ? error : new Error('Vocabulary cursor read failed', { cause: error })) }
                    }
                })
                await done
                return vocabularyGenerationWordsSchema.parse(top.map(({ id, term, sourceLanguage, reviewCount }) => ({ id, term, sourceLanguage, reviewCount })))
            } catch (error) {
                try { transaction.abort() } catch { /* Already terminal. */ }
                await done.catch(() => undefined)
                throw error
            }
        }),

        review: (id) => run('The vocabulary could not be updated.', async () => {
            const db = await connection.open()
            return write(db, async (store) => {
                const existing = readItem(await promisify(store.get(id)))
                if (!existing) return undefined
                const item: VocabularyItemV1 = { ...existing, reviewCount: existing.reviewCount + 1, updatedAt: now() }
                await promisify(store.put(item))
                return item
            })
        }),

        list: (query) => run('The vocabulary could not be read.', async () => {
            const db = await connection.open()
            const index = db.transaction(VOCABULARY_STORE, 'readonly').objectStore(VOCABULARY_STORE).index(BY_UPDATED_INDEX)
            const range = query.cursor ? IDBKeyRange.upperBound([query.cursor.updatedAt, query.cursor.id], true) : null
            const needle = (query.query ?? '').trim().toLowerCase()
            const items: VocabularyItemV1[] = []
            let scanned = 0
            let lastScanned: VocabularyCursor | undefined
            let hasMore = false
            let truncated = false
            await walkCursor(index.openCursor(range, 'prev'), (cursor) => {
                const full = items.length >= query.limit
                const exhausted = needle !== '' && scanned >= scanLimit
                if (full || exhausted) {
                    hasMore = true
                    truncated = exhausted && !full
                    return false
                }
                const item = readItem(cursor.value)
                scanned += 1
                if (item) {
                    lastScanned = { updatedAt: item.updatedAt, id: item.id }
                    if (needle === '' || matches(item, needle)) items.push(item)
                }
                return true
            })
            return { items, truncated, ...(hasMore && lastScanned ? { nextCursor: lastScanned } : {}) }
        }),

        count: () => run('The vocabulary could not be read.', async () => {
            const db = await connection.open()
            return promisify(db.transaction(VOCABULARY_STORE, 'readonly').objectStore(VOCABULARY_STORE).count())
        }),

        words: () => run('The vocabulary could not be read.', async () => {
            if (knownWords) return knownWords
            const db = await connection.open()
            const transaction = db.transaction(VOCABULARY_STORE, 'readonly')
            const done = completion(transaction)
            const store = transaction.objectStore(VOCABULARY_STORE)
            const words: VocabularyWord[] = []
            for (let last: string | undefined; ;) {
                const page: unknown[] = await promisify(store.getAll(last === undefined ? null : IDBKeyRange.lowerBound(last, true), WORDS_PAGE_SIZE))
                for (const value of page) {
                    const item = readItem(value)
                    if (item) words.push({ term: item.term, sourceLanguage: item.sourceLanguage })
                }
                last = (page.at(-1) as { id: string } | undefined)?.id
                if (page.length < WORDS_PAGE_SIZE) break
            }
            await done
            knownWords = words
            return words
        }),

        forget: (id) => run('The vocabulary could not be updated.', async () => {
            const db = await connection.open()
            const deleted = await write(db, async (store) => {
                const key = await promisify(store.getKey(id))
                if (key === undefined) return false
                await promisify(store.delete(id))
                return true
            })
            if (deleted) wordsChanged()
            return deleted
        }),

        clear: () => run('The vocabulary could not be cleared.', async () => {
            const db = await connection.open()
            const cleared = await write(db, async (store) => {
                const count = await promisify(store.count())
                if (count === 0) return false
                await promisify(store.clear())
                return true
            })
            if (cleared) wordsChanged()
            return cleared
        }),

        exclusive: (operation) => run('The vocabulary could not be synced.', async () => {
            const result = await write(await connection.open(), operation)
            if (result.changed) wordsChanged()
            return result
        }),
    }
}
