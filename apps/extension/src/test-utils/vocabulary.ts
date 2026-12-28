import type { VocabularyItemV1, VocabularyListQuery, VocabularyPage } from '@limid/contracts'
import { vi } from 'vitest'
import type { VocabularyClient } from '../platform/chrome/runtime/vocabulary-client'

export interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void }
export function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

export const vocabularyItem = (id: string): VocabularyItemV1 => ({
    schemaVersion: 1, id, dedupeKey: 'a'.repeat(64), term: id, description: id + ' explained',
    sourceLanguage: 'en', targetLanguage: 'zh-Hans', createdAt: 1, updatedAt: 2, reviewCount: 3,
})

/** Deferred page/count/write replies expose ordering and ownership without browser timing assumptions. */
export function controlledVocabularyClient() {
    const pages: { query: VocabularyListQuery; pending: Deferred<VocabularyPage> }[] = []
    const counts: Deferred<number>[] = []
    const forgets: { id: string; pending: Deferred<undefined> }[] = []
    const clears: Deferred<undefined>[] = []
    const listeners = new Set<() => void>()
    const client: VocabularyClient = {
        list: vi.fn((query: VocabularyListQuery) => { const pending = deferred<VocabularyPage>(); pages.push({ query, pending }); return pending.promise }),
        count: vi.fn(() => { const pending = deferred<number>(); counts.push(pending); return pending.promise }),
        forget: vi.fn((id: string) => { const pending = deferred<undefined>(); forgets.push({ id, pending }); return pending.promise }),
        clear: vi.fn(() => { const pending = deferred<undefined>(); clears.push(pending); return pending.promise }),
        subscribe: vi.fn((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }),
        collect: vi.fn(async () => ({ item: vocabularyItem('collected'), created: true })),
        lookup: vi.fn(async () => undefined),
        sample: vi.fn(async () => []),
        generationWords: vi.fn(async () => []),
        review: vi.fn(async () => undefined),
    }
    return { client, pages, counts, forgets, clears, listeners }
}
