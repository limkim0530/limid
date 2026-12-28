import { describe, expect, it } from 'vitest'
import { historyImportResponseSchema } from './backup'
import { historyItemV1Schema, historyRequestSchema, historyResponseSchema, historyStatsSchema, MAX_HISTORY_PAGE_SIZE, MAX_IMPORT_BATCH } from './history'

const item = { outputRenderingFormat: 'inherit' as const, favorite: false,
    schemaVersion: 1,
    id: 'h1',
    dedupeKey: 'a'.repeat(64),
    createdAt: 1,
    updatedAt: 2,
    text: 'Hello',
    result: '你好',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-Hans',
    actionId: 'translate',
    actionName: 'Translate',
    providerId: 'p1',
    providerName: 'Provider',
    modelId: 'gpt-4o-mini',
    surface: 'workbench',
}

describe('history contracts', () => {
    it('accepts current V1 NUL identities and opaque source keys without adding fields', () => {
        const a = { ...item, actionId: 'a\0auto', sourceLanguage: 'en', targetLanguage: 'zh-Hans', text: 'passage' }
        const b = { ...item, actionId: 'a', sourceLanguage: 'auto', targetLanguage: 'en', text: 'zh-Hans\0passage' }
        for (const value of [a, b]) {
            for (const dedupeKey of ['f'.repeat(64), '795e2f1f286c8a55d8080a581f4f32e1c1ca3c3187e54c7e3e174c76179d4879']) {
                const parsed = historyItemV1Schema.parse({ ...value, dedupeKey })
                expect(parsed).toEqual({ ...value, dedupeKey })
                expect(parsed.favorite).toBe(false)
                expect(parsed.resultTruncated).toBeUndefined()
            }
        }
    })
    it.each([true, false])('preserves explicit favorite %s while stripping the private index key', (favorite) => {
        const parsed = historyItemV1Schema.parse({ ...item, favorite, favoriteKey: 1 })
        expect(parsed.favorite).toBe(favorite)
        expect(parsed).not.toHaveProperty('favoriteKey')
    })
    it('requires explicit boolean stars and a closed filter', () => {
        for (const favorite of [true, false]) {
            expect(historyRequestSchema.safeParse({ version: 1, type: 'history.favorite.set', id: 'h1', favorite }).success).toBe(true)
        }
        for (const favorite of [undefined, 'true', 1, null]) {
            expect(historyRequestSchema.safeParse({ version: 1, type: 'history.favorite.set', id: 'h1', favorite }).success).toBe(false)
            expect(historyItemV1Schema.safeParse({ ...item, favorite }).success).toBe(false)
        }
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.favorite.set', id: '', favorite: true }).success).toBe(false)
        for (const filter of ['all', 'favorites']) {
            expect(historyRequestSchema.safeParse({ version: 1, type: 'history.list', payload: { limit: 30, filter } }).success).toBe(true)
        }
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.list', payload: { limit: 30, filter: 'starred' } }).success).toBe(false)
    })
    it('requires both current statistics and all five import counts without defaults', () => {
        expect(historyStatsSchema.parse({ count: 3, favoriteCount: 1 })).toEqual({ count: 3, favoriteCount: 1 })
        expect(historyStatsSchema.safeParse({ count: 2, favoriteCount: 3 }).success).toBe(false)
        expect(historyStatsSchema.safeParse({ count: 3, favoriteCount: -1 }).success).toBe(false)
        const stats = { count: 3, favoriteCount: 1 }
        for (const field of Object.keys(stats)) {
            const partial = { ...stats }
            Reflect.deleteProperty(partial, field)
            expect(historyStatsSchema.safeParse(partial).success).toBe(false)
            expect(historyResponseSchema.safeParse({ version: 1, type: 'history.stats', payload: partial }).success).toBe(false)
        }
        const counts = { added: 1, updated: 2, skipped: 3, overflow: 0, pruned: 0 }
        expect(historyImportResponseSchema.parse({ version: 1, type: 'history.imported', payload: counts })).toMatchObject({ payload: counts })
        for (const field of Object.keys(counts)) {
            const partial = { ...counts }
            Reflect.deleteProperty(partial, field)
            expect(historyImportResponseSchema.safeParse({ version: 1, type: 'history.imported', payload: partial }).success).toBe(false)
        }
        expect(historyResponseSchema.parse({ version: 1, type: 'history.favorite', payload: {} })).toMatchObject({ payload: {} })
    })
    it.each([true, false, undefined])('keeps the result truncation fact %s separately from search truncation', (resultTruncated) => {
        const parsed = historyItemV1Schema.parse({ ...item, ...(resultTruncated === undefined ? {} : { resultTruncated }) })
        expect(parsed.resultTruncated).toBe(resultTruncated)
        const page = historyResponseSchema.parse({ version: 1, type: 'history.page', payload: { items: [parsed], truncated: false } })
        expect(page).toMatchObject({ payload: { truncated: false, items: [parsed] } })
        expect(historyItemV1Schema.safeParse({ ...item, resultTruncated: 'false' }).success).toBe(false)
    })
    it('accepts a stored item and strips unknown fields', () => {
        const parsed = historyItemV1Schema.parse({ ...item, apiKey: 'sk-secret', usage: { inputTokens: 1, outputTokens: 2 } })
        expect(parsed).not.toHaveProperty('apiKey')
        expect(parsed.usage).toEqual({ inputTokens: 1, outputTokens: 2 })
    })

    it('rejects malformed items', () => {
        const malformed = [
            { ...item, dedupeKey: 'short' },
            { ...item, surface: 'options' },
            { ...item, text: '' },
            { ...item, targetLanguage: 'auto' },
            { ...item, schemaVersion: 2 },
            { ...item, actionName: '' },
            { ...item, createdAt: -1 },
        ]
        for (const candidate of malformed) {
            expect(historyItemV1Schema.safeParse(candidate).success, JSON.stringify(candidate)).toBe(false)
        }
    })

    it('validates requests: page size, cursor, query length and ids', () => {
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.list', payload: { limit: 30 } }).success).toBe(true)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.list', payload: { limit: 30, cursor: { updatedAt: 5, id: 'h1' }, query: 'fox' } }).success).toBe(true)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.list', payload: { limit: MAX_HISTORY_PAGE_SIZE + 1 } }).success).toBe(false)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.list', payload: { limit: 0 } }).success).toBe(false)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.list', payload: { limit: 10, query: 'x'.repeat(201) } }).success).toBe(false)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.delete', id: '' }).success).toBe(false)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.delete', id: 'h1' }).success).toBe(true)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.clear' }).success).toBe(true)
        expect(historyRequestSchema.safeParse({ version: 2, type: 'history.clear' }).success).toBe(false)
        expect(historyRequestSchema.safeParse({ version: 1, type: 'history.export' }).success).toBe(false)
    })

    it('validates responses', () => {
        expect(historyResponseSchema.safeParse({ version: 1, type: 'history.page', payload: { items: [item], truncated: false } }).success).toBe(true)
        expect(historyResponseSchema.safeParse({ version: 1, type: 'history.page', payload: { items: [item], nextCursor: { updatedAt: 2, id: 'h1' }, truncated: true } }).success).toBe(true)
        expect(historyResponseSchema.safeParse({ version: 1, type: 'history.stats', payload: { count: 3, favoriteCount: 0 } }).success).toBe(true)
        expect(historyResponseSchema.safeParse({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', message: 'x', retryable: true } } }).success).toBe(true)
        expect(historyResponseSchema.safeParse({ version: 1, type: 'history.page', payload: { items: 'nope', truncated: false } }).success).toBe(false)
    })

    it('validates import batches and their outcome', () => {
        const batch = (items: unknown[]) => historyRequestSchema.safeParse({ version: 1, type: 'history.import', payload: { items } }).success
        expect(batch([item])).toBe(true)
        expect(batch(Array.from({ length: MAX_IMPORT_BATCH }, (_, index) => ({ ...item, id: `h${index}` })))).toBe(true)
        expect(batch([])).toBe(false)
        expect(batch(Array.from({ length: MAX_IMPORT_BATCH + 1 }, (_, index) => ({ ...item, id: `h${index}` })))).toBe(false)
        expect(batch([{ ...item, dedupeKey: 'short' }])).toBe(false)
        expect(historyImportResponseSchema.safeParse({ version: 1, type: 'history.imported', payload: { added: 1, updated: 0, skipped: 2, overflow: 0, pruned: 0 } }).success).toBe(true)
        expect(historyImportResponseSchema.safeParse({ version: 1, type: 'history.imported', payload: { added: -1, updated: 0, skipped: 0 } }).success).toBe(false)
        expect(historyImportResponseSchema.safeParse({ version: 1, type: 'history.imported', payload: { added: 1, updated: 0 } }).success).toBe(false)
        expect(historyImportResponseSchema.safeParse({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', message: 'x', retryable: true } } }).success).toBe(true)
        // The page union never learns the import reply, so the Side Panel bundle stays free of it.
        expect(historyResponseSchema.safeParse({ version: 1, type: 'history.imported', payload: { added: 1, updated: 0, skipped: 2 } }).success).toBe(false)
        expect(historyImportResponseSchema.safeParse({ version: 1, type: 'history.stats', payload: { count: 3 } }).success).toBe(false)
    })
})
