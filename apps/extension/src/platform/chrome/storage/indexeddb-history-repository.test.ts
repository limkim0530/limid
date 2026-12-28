import 'fake-indexeddb/auto'
import { defaultActions, type HistoryItemV1, type NewHistoryEntry } from '@limid/contracts'
import { isTranslationError } from '@limid/core'
import { IDBDatabase, IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createIndexedDbHistoryRepository, type IndexedDbHistoryRepositoryOptions } from './indexeddb-history-repository'

const digest = (algorithm: 'SHA-256', data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> => webcrypto.subtle.digest(algorithm, data)

function setup(overrides: Partial<IndexedDbHistoryRepositoryOptions> = {}) {
    let id = 0
    let clock = 1_000
    return createIndexedDbHistoryRepository({ indexedDB: new IDBFactory(), createId: () => `h${++id}`, digest, now: () => ++clock, ...overrides })
}

const entry = (text: string, extra: Partial<NewHistoryEntry> = {}): NewHistoryEntry => ({
    outputRenderingFormat: 'inherit' as const,
    text,
    result: `${text} translated`,
    sourceLanguage: 'auto',
    targetLanguage: 'zh-Hans',
    actionId: 'translate',
    actionName: 'Translate',
    providerId: 'p1',
    providerName: 'Provider',
    modelId: 'gpt-4o-mini',
    surface: 'workbench',
    ...extra,
})

describe('IndexedDB history repository', () => {
    it('searches both localized built-in names with ordinary filters and cursors using only readonly transactions', async () => {
        const repository = setup()
        const actions = defaultActions()
        const chinese = ['翻译', '润色', '总结', '分析', '趣味短文', '逐词造句']
        for (const action of actions) await repository.record(entry(`source-${action.id}`, { actionId: action.id, actionName: 'Archived metadata', result: `raw-${action.id}` }), { maxItems: 100 })
        for (const actionId of ['constructor', 'translate-copy']) await repository.record(entry(`source-${actionId}`, { actionId, actionName: 'Translate', result: 'Custom result' }), { maxItems: 100 })
        const before = (await repository.list({ limit: 20 })).items
        const builtin = before.find(item => item.actionId === 'translate')!
        await repository.setFavorite(builtin.id, true)
        const frozen = (await repository.list({ limit: 20 })).items
        const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction')
        try {
            for (const [index, action] of actions.entries()) {
                expect((await repository.list({ limit: 20, query: chinese[index]! })).items.map(item => item.actionId)).toEqual([action.id])
                expect((await repository.list({ limit: 20, query: action.name.toUpperCase() })).items.some(item => item.actionId === action.id)).toBe(true)
            }
            expect((await repository.list({ limit: 20, query: '趣味', filter: 'favorites' })).items).toEqual([])
            expect((await repository.list({ limit: 20, query: '翻译', filter: 'favorites' })).items.map(item => item.id)).toEqual([builtin.id])
            const first = await repository.list({ limit: 1, query: 'translate' })
            expect(first.nextCursor).toBeDefined()
            const rest = await repository.list({ limit: 20, query: 'translate', cursor: first.nextCursor! })
            expect(new Set([...first.items, ...rest.items].map(item => item.id)).size).toBe(3)
            expect(rest.nextCursor).toBeUndefined()
            expect(rest.truncated).toBe(false)
            expect((await repository.list({ limit: 20, query: 'archived metadata' })).items).toHaveLength(6)
            expect((await repository.list({ limit: 20, query: 'custom result' })).items).toHaveLength(2)
            expect((await repository.list({ limit: 20 })).items).toEqual(frozen)
            expect(transactions.mock.calls.every(([, mode]) => mode === 'readonly')).toBe(true)
        } finally { transactions.mockRestore() }
    })
    it('replaces the truncation fact together with each deduplicated result', async () => {
        const repository = setup()
        const first = await repository.record(entry('same', { result: 'cut', resultTruncated: true }), { maxItems: 100 })
        expect((await repository.list({ limit: 1 })).items[0]?.resultTruncated).toBe(true)
        const second = await repository.record(entry('same', { result: 'complete', resultTruncated: false }), { maxItems: 100 })
        expect(second).toMatchObject({ id: first.id, resultTruncated: false })
        await repository.record(entry('same', { result: 'unknown' }), { maxItems: 100 })
        const last = (await repository.list({ limit: 1 })).items[0]
        expect(last?.result).toBe('unknown')
        expect(last?.resultTruncated).toBeUndefined()
        expect(await repository.count()).toBe(1)
    })
    it('records a new entry and updates the same translation in place', async () => {
        const repository = setup()
        const first = await repository.record(entry('Hello'), { maxItems: 100 })
        expect(first.dedupeKey).toMatch(/^[0-9a-f]{64}$/)
        const second = await repository.record(entry('Hello', { result: 'second', modelId: 'o3-mini', usage: { outputTokens: 3 } }), { maxItems: 100 })
        expect(second.id).toBe(first.id)
        expect(second.createdAt).toBe(first.createdAt)
        expect(second.updatedAt).toBeGreaterThan(first.updatedAt)
        expect(second).toMatchObject({ result: 'second', modelId: 'o3-mini', usage: { outputTokens: 3 } })
        expect(await repository.count()).toBe(1)
        const third = await repository.record(entry('Hello', { targetLanguage: 'ja' }), { maxItems: 100 })
        expect(third.id).not.toBe(first.id)
        expect(await repository.count()).toBe(2)
        expect((await repository.list({ limit: 10 })).items.map((item) => item.id)).toEqual([third.id, first.id])
    })

    it('prunes the oldest entries beyond maxItems inside the write', async () => {
        const repository = setup()
        for (const text of ['one', 'two', 'three', 'four', 'five']) {
            await repository.record(entry(text), { maxItems: 3 })
        }
        expect(await repository.count()).toBe(3)
        expect((await repository.list({ limit: 10 })).items.map((item) => item.text)).toEqual(['five', 'four', 'three'])
    })

    it('pages newest-first through a cursor without gaps or duplicates', async () => {
        const repository = setup()
        for (let index = 0; index < 7; index++) {
            await repository.record(entry(`entry ${index}`), { maxItems: 100 })
        }
        const first = await repository.list({ limit: 3 })
        expect(first.items.map((item) => item.text)).toEqual(['entry 6', 'entry 5', 'entry 4'])
        expect(first.nextCursor).toBeDefined()
        const second = await repository.list({ limit: 3, cursor: first.nextCursor! })
        expect(second.items.map((item) => item.text)).toEqual(['entry 3', 'entry 2', 'entry 1'])
        const third = await repository.list({ limit: 3, cursor: second.nextCursor! })
        expect(third.items.map((item) => item.text)).toEqual(['entry 0'])
        expect(third.nextCursor).toBeUndefined()
        expect(third.truncated).toBe(false)
        const exact = await repository.list({ limit: 7 })
        expect(exact.items).toHaveLength(7)
        expect(exact.nextCursor).toBeUndefined()
    })

    it('orders equal timestamps deterministically', async () => {
        const repository = setup({ now: () => 5 })
        for (const text of ['a', 'b', 'c']) {
            await repository.record(entry(text), { maxItems: 100 })
        }
        const page1 = await repository.list({ limit: 2 })
        const page2 = await repository.list({ limit: 2, cursor: page1.nextCursor! })
        const ids = [...page1.items, ...page2.items].map((item) => item.id)
        expect(new Set(ids).size).toBe(3)
        expect(page2.nextCursor).toBeUndefined()
    })

    it('searches case-insensitively across text, result and action name and reports truncation', async () => {
        const repository = setup({ scanLimit: 2 })
        await repository.record(entry('The quick brown FOX'), { maxItems: 100 })
        await repository.record(entry('A lazy dog', { result: 'fox in result' }), { maxItems: 100 })
        await repository.record(entry('Nothing here', { actionName: 'Foxify' }), { maxItems: 100 })
        await repository.record(entry('Unrelated'), { maxItems: 100 })
        const page = await repository.list({ limit: 10, query: ' fox ' })
        expect(page.items.map((item) => item.text)).toEqual(['Nothing here'])
        expect(page.truncated).toBe(true)
        expect(page.nextCursor).toBeDefined()
        const rest = await repository.list({ limit: 10, query: 'fox', cursor: page.nextCursor! })
        expect(rest.items.map((item) => item.text)).toEqual(['A lazy dog', 'The quick brown FOX'])
        expect(rest.truncated).toBe(false)
        expect(rest.nextCursor).toBeUndefined()
        expect((await repository.list({ limit: 10, query: 'zzz' })).items).toEqual([])
    })

    it('removes one entry, ignores unknown ids and clears everything', async () => {
        const repository = setup()
        const kept = await repository.record(entry('keep'), { maxItems: 100 })
        const gone = await repository.record(entry('gone'), { maxItems: 100 })
        await repository.remove(gone.id)
        await repository.remove('unknown')
        expect((await repository.list({ limit: 10 })).items.map((item) => item.id)).toEqual([kept.id])
        await repository.clear()
        expect(await repository.count()).toBe(0)
    })

    it('serialises concurrent writes so duplicates cannot race in', async () => {
        const repository = setup()
        const [a, b, c] = await Promise.all([
            repository.record(entry('same'), { maxItems: 100 }),
            repository.record(entry('same'), { maxItems: 100 }),
            repository.record(entry('other'), { maxItems: 100 }),
        ])
        expect(a.id).toBe(b.id)
        expect(c.id).not.toBe(a.id)
        expect(await repository.count()).toBe(2)
    })

    it('reports STORAGE_FAILED with a safe message when the database cannot be opened', async () => {
        const broken = { open: () => { throw new Error('private disk path') } } as unknown as IDBFactory
        const repository = setup({ indexedDB: broken })
        const failure = await repository.record(entry('x'), { maxItems: 100 }).catch((error: unknown) => error)
        if (!isTranslationError(failure)) throw new Error('Expected a TranslationError')
        expect(failure.code).toBe('STORAGE_FAILED')
        expect(failure.retryable).toBe(true)
        expect(failure.message).not.toContain('private disk path')
        // The queue recovers: a later call still runs instead of hanging behind the failure.
        await expect(repository.count()).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
    })

    it('rejects entries that violate the schema without writing', async () => {
        const repository = setup()
        await expect(repository.record(entry('', { result: 'x' }), { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
        expect(await repository.count()).toBe(0)
    })
})

describe('IndexedDB history import', () => {
    it.each([true, false, undefined])('takes %s from a newer imported result instead of borrowing the old marker', async (resultTruncated) => {
        const repository = setup()
        const existing = await repository.record(entry('same', { result: 'old', resultTruncated: true }), { maxItems: 100 })
        const newer = { ...existing, result: 'new', updatedAt: existing.updatedAt + 1 }
        delete newer.resultTruncated
        if (resultTruncated !== undefined) newer.resultTruncated = resultTruncated
        expect(await repository.importMany([newer], { maxItems: 100 })).toEqual({ added: 0, updated: 1, skipped: 0, overflow: 0, pruned: 0 })
        const item = (await repository.list({ limit: 1 })).items[0]
        expect(item?.result).toBe('new')
        expect(item?.resultTruncated).toBe(resultTruncated)
    })
    const stored = (text: string, extra: Partial<HistoryItemV1> = {}): HistoryItemV1 => ({ favorite: false,
        schemaVersion: 1, id: `file-${text}`, dedupeKey: 'f'.repeat(64), createdAt: 500, updatedAt: 600, ...entry(text), ...extra,
    })

    it('adds new entries with their file ids, re-derives dedupe keys and is idempotent on a second import', async () => {
        const repository = setup()
        const items = [stored('one'), stored('two'), stored('three')]
        expect(await repository.importMany(items, { maxItems: 100 })).toEqual({ added: 3, updated: 0, skipped: 0, overflow: 0, pruned: 0 })
        const page = await repository.list({ limit: 10 })
        expect(page.items.map((item) => item.id).sort()).toEqual(['file-one', 'file-three', 'file-two'])
        // The file's key is never trusted: it is recomputed from action, languages and text.
        const recorded = await repository.record(entry('one'), { maxItems: 100 })
        expect(recorded.id).toBe('file-one')
        expect(recorded.dedupeKey).not.toBe('f'.repeat(64))
        expect(await repository.count()).toBe(3)
        expect(await repository.importMany(items, { maxItems: 100 })).toEqual({ added: 0, updated: 0, skipped: 3, overflow: 0, pruned: 0 })
        expect(await repository.count()).toBe(3)
    })

    it('replaces a stored entry only with a newer copy, keeping the stored id and the earlier createdAt', async () => {
        const repository = setup()
        const existing = await repository.record(entry('same', { result: 'stored' }), { maxItems: 100 })
        const older = stored('same', { result: 'older', createdAt: 1, updatedAt: existing.updatedAt - 1 })
        const equal = stored('same', { result: 'equal', updatedAt: existing.updatedAt })
        const newer = stored('same', { result: 'newer', createdAt: 5_000, updatedAt: existing.updatedAt + 1, modelId: 'o3', usage: { outputTokens: 9 } })
        expect(await repository.importMany([older, equal], { maxItems: 100 })).toEqual({ added: 0, updated: 0, skipped: 2, overflow: 0, pruned: 0 })
        expect((await repository.list({ limit: 1 })).items[0]).toMatchObject({ id: existing.id, result: 'stored' })
        expect(await repository.importMany([newer], { maxItems: 100 })).toEqual({ added: 0, updated: 1, skipped: 0, overflow: 0, pruned: 0 })
        const [item] = (await repository.list({ limit: 1 })).items
        expect(item).toMatchObject({ id: existing.id, result: 'newer', modelId: 'o3', usage: { outputTokens: 9 }, createdAt: existing.createdAt, updatedAt: existing.updatedAt + 1, dedupeKey: existing.dedupeKey })
        expect(await repository.count()).toBe(1)
    })

    it('gives an entry a fresh id when its file id belongs to a different translation', async () => {
        const repository = setup()
        const first = await repository.record(entry('first'), { maxItems: 100 })
        expect(await repository.importMany([stored('second', { id: first.id })], { maxItems: 100 })).toEqual({ added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 })
        const items = (await repository.list({ limit: 10 })).items
        expect(items).toHaveLength(2)
        expect(items.find((item) => item.text === 'second')?.id).toMatch(/^h\d+$/)
        expect(items.find((item) => item.text === 'first')?.id).toBe(first.id)
    })

    it('prunes to maxItems after the batch, dropping the oldest by updatedAt', async () => {
        const repository = setup()
        const items = [stored('a', { updatedAt: 10 }), stored('b', { updatedAt: 30 }), stored('c', { updatedAt: 20 }), stored('d', { updatedAt: 40 })]
        expect(await repository.importMany(items, { maxItems: 2 })).toEqual({ added: 4, updated: 0, skipped: 0, overflow: 0, pruned: 2 })
        expect((await repository.list({ limit: 10 })).items.map((item) => item.text)).toEqual(['d', 'b'])
    })

    it('writes nothing from a batch whose entry fails the schema, and reports STORAGE_FAILED', async () => {
        const repository = setup()
        await repository.record(entry('kept'), { maxItems: 100 })
        const failure = await repository.importMany([stored('fine'), stored('bad', { actionName: '' })], { maxItems: 100 }).catch((error: unknown) => error)
        if (!isTranslationError(failure)) throw new Error('Expected a TranslationError')
        expect(failure.code).toBe('STORAGE_FAILED')
        expect(failure.reason).toBe('history-failed')
        expect((await repository.list({ limit: 10 })).items.map((item) => item.text)).toEqual(['kept'])
        // The queue recovers.
        expect(await repository.importMany([stored('fine')], { maxItems: 100 })).toEqual({ added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 })
    })
})
