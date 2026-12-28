import { describe, expect, it } from 'vitest'
import { vocabularyImportResponseSchema } from './backup'
import { MAX_IMPORT_BATCH } from './history'
import {
    MAX_VOCABULARY_MATCH_TEXT_LENGTH, MAX_VOCABULARY_MATCH_TEXTS, MAX_VOCABULARY_PAGE_SIZE, MAX_VOCABULARY_TERM_CODE_POINTS, newVocabularyEntrySchema, VOCABULARY_QUICK_REQUEST_TYPES,
    vocabularyItemV1Schema, vocabularyQuickResponseSchema, vocabularyRequestSchema, vocabularyResponseSchema,
} from './vocabulary'

const item = {
    schemaVersion: 1,
    id: 'v1',
    dedupeKey: 'b'.repeat(64),
    term: 'serendipity',
    description: 'serendipity (serendipity)\n[English] · /ˌsɛrənˈdɪpɪti/',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-Hans',
    createdAt: 1,
    updatedAt: 2,
    reviewCount: 0,
}

describe('vocabulary contracts', () => {
    it('bounds the page text of one match request', () => {
        const request = (texts: unknown) => vocabularyRequestSchema.safeParse({ version: 1, type: 'vocabulary.match', payload: { texts } }).success
        const text = (length: number) => ({ text: 'x'.repeat(length), language: 'auto' })
        expect(request([text(1), { text: 'Das Gift', language: 'de' }, { text: 'any', language: 'claimed-by-page' }])).toBe(true)
        expect(request([text(MAX_VOCABULARY_MATCH_TEXT_LENGTH)])).toBe(true)
        expect(request(Array.from({ length: MAX_VOCABULARY_MATCH_TEXTS }, () => text(1)))).toBe(true)
        for (const texts of [[], [text(0)], [text(MAX_VOCABULARY_MATCH_TEXT_LENGTH + 1)], Array.from({ length: MAX_VOCABULARY_MATCH_TEXTS + 1 }, () => text(1)),
            [{ text: 'x' }], [{ text: 'x', language: '' }], [{ text: 'x', language: 'x'.repeat(36) }], undefined]) expect(request(texts)).toBe(false)
        expect(VOCABULARY_QUICK_REQUEST_TYPES).toContain('vocabulary.match')
    })

    it('accepts a stored item and strips unknown fields', () => {
        const parsed = vocabularyItemV1Schema.parse({ ...item, apiKey: 'sk-secret' })
        expect(parsed).not.toHaveProperty('apiKey')
        expect(parsed.reviewCount).toBe(0)
    })

    it('rejects malformed items and terms', () => {
        const malformed = [
            { ...item, dedupeKey: 'short' },
            { ...item, term: '' },
            { ...item, term: '   ' },
            { ...item, term: 'line one\nline two' },
            { ...item, term: 'x'.repeat(MAX_VOCABULARY_TERM_CODE_POINTS + 1) },
            { ...item, reviewCount: -1 },
            { ...item, reviewCount: 1.5 },
            { ...item, targetLanguage: 'auto' },
            { ...item, schemaVersion: 2 },
        ]
        for (const candidate of malformed) {
            expect(vocabularyItemV1Schema.safeParse(candidate).success, JSON.stringify(candidate)).toBe(false)
        }
        expect(vocabularyItemV1Schema.safeParse({ ...item, term: '😀'.repeat(MAX_VOCABULARY_TERM_CODE_POINTS) }).success).toBe(true)
    })

    it('trims terms in new entries and keeps only the four user fields', () => {
        const parsed = newVocabularyEntrySchema.parse({ ...item, term: '  ice cream ' })
        expect(parsed).toEqual({ term: 'ice cream', description: item.description, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' })
    })

    it('validates requests', () => {
        const ok = (request: unknown) => expect(vocabularyRequestSchema.safeParse(request).success, JSON.stringify(request)).toBe(true)
        const bad = (request: unknown) => expect(vocabularyRequestSchema.safeParse(request).success, JSON.stringify(request)).toBe(false)
        ok({ version: 1, type: 'vocabulary.collect', payload: { term: 'hello', description: '你好', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } })
        bad({ version: 1, type: 'vocabulary.collect', payload: { term: 'a\nb', description: '', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } })
        ok({ version: 1, type: 'vocabulary.lookup', payload: { term: 'hello', sourceLanguage: 'auto' } })
        ok({ version: 1, type: 'vocabulary.lookup', payload: { term: 'hello', sourceLanguage: 'de' } })
        bad({ version: 1, type: 'vocabulary.lookup', payload: { term: 'hello' } })
        bad({ version: 1, type: 'vocabulary.lookup', payload: { term: '', sourceLanguage: 'auto' } })
        ok({ version: 1, type: 'vocabulary.forget', id: 'v1' })
        bad({ version: 1, type: 'vocabulary.forget', id: '' })
        ok({ version: 1, type: 'vocabulary.list', payload: { limit: 30, cursor: { updatedAt: 5, id: 'v1' }, query: 'ser' } })
        bad({ version: 1, type: 'vocabulary.list', payload: { limit: MAX_VOCABULARY_PAGE_SIZE + 1 } })
        bad({ version: 1, type: 'vocabulary.list', payload: { limit: 10, query: 'x'.repeat(201) } })
        ok({ version: 1, type: 'vocabulary.stats' })
        ok({ version: 1, type: 'vocabulary.clear' })
        bad({ version: 2, type: 'vocabulary.clear' })
        bad({ version: 1, type: 'vocabulary.export' })
    })

    it('validates responses and keeps the quick subset narrower than the page union', () => {
        expect(vocabularyResponseSchema.safeParse({ version: 1, type: 'vocabulary.item', payload: { item, created: true } }).success).toBe(true)
        expect(vocabularyResponseSchema.safeParse({ version: 1, type: 'vocabulary.lookup', payload: {} }).success).toBe(true)
        expect(vocabularyResponseSchema.safeParse({ version: 1, type: 'vocabulary.page', payload: { items: [item], truncated: false } }).success).toBe(true)
        expect(vocabularyResponseSchema.safeParse({ version: 1, type: 'vocabulary.stats', payload: { count: 2 } }).success).toBe(true)
        expect(vocabularyResponseSchema.safeParse({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', message: 'x', retryable: false } } }).success).toBe(true)
        expect(vocabularyQuickResponseSchema.safeParse({ version: 1, type: 'vocabulary.item', payload: { item, created: false } }).success).toBe(true)
        expect(vocabularyQuickResponseSchema.safeParse({ version: 1, type: 'vocabulary.page', payload: { items: [], truncated: false } }).success).toBe(false)
        expect(vocabularyQuickResponseSchema.safeParse({ version: 1, type: 'vocabulary.stats', payload: { count: 2 } }).success).toBe(false)
        expect(VOCABULARY_QUICK_REQUEST_TYPES).toEqual(['vocabulary.collect', 'vocabulary.lookup', 'vocabulary.forget', 'vocabulary.match'])
    })

    it('validates import batches and their outcome, and keeps the import out of the quick subset', () => {
        const batch = (items: unknown[]) => vocabularyRequestSchema.safeParse({ version: 1, type: 'vocabulary.import', payload: { items } }).success
        expect(batch([item])).toBe(true)
        expect(batch(Array.from({ length: MAX_IMPORT_BATCH }, (_, index) => ({ ...item, id: `v${index}` })))).toBe(true)
        expect(batch([])).toBe(false)
        expect(batch(Array.from({ length: MAX_IMPORT_BATCH + 1 }, (_, index) => ({ ...item, id: `v${index}` })))).toBe(false)
        expect(batch([{ ...item, term: '' }])).toBe(false)
        expect((VOCABULARY_QUICK_REQUEST_TYPES as readonly string[]).includes('vocabulary.import')).toBe(false)
        expect(vocabularyImportResponseSchema.safeParse({ version: 1, type: 'vocabulary.imported', payload: { added: 1, updated: 0, skipped: 2, overflow: 0 } }).success).toBe(true)
        expect(vocabularyImportResponseSchema.safeParse({ version: 1, type: 'vocabulary.imported', payload: { added: 1, updated: 0, skipped: 2 } }).success).toBe(false)
        expect(vocabularyImportResponseSchema.safeParse({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', message: 'x', retryable: false } } }).success).toBe(true)
        // Neither the page union nor the quick subset learns the import reply.
        expect(vocabularyResponseSchema.safeParse({ version: 1, type: 'vocabulary.imported', payload: { added: 1, updated: 0, skipped: 2, overflow: 0 } }).success).toBe(false)
        expect(vocabularyQuickResponseSchema.safeParse({ version: 1, type: 'vocabulary.imported', payload: { added: 1, updated: 0, skipped: 2, overflow: 0 } }).success).toBe(false)
    })

    it('validates review requests and replies while preserving the Quick UI boundary', () => {
        expect(vocabularyRequestSchema.safeParse({ version: 1, type: 'vocabulary.sample' }).success).toBe(true)
        expect(vocabularyRequestSchema.safeParse({ version: 1, type: 'vocabulary.review', id: 'v1' }).success).toBe(true)
        for (const id of ['', 'x'.repeat(65), 5, undefined]) {
            expect(vocabularyRequestSchema.safeParse({ version: 1, type: 'vocabulary.review', id }).success).toBe(false)
        }
        for (const payload of [{ item }, {}]) {
            const response = { version: 1, type: 'vocabulary.reviewed', payload }
            expect(vocabularyResponseSchema.safeParse(response).success).toBe(true)
            expect(vocabularyQuickResponseSchema.safeParse(response).success).toBe(false)
        }
        expect(vocabularyResponseSchema.safeParse({ version: 1, type: 'vocabulary.reviewed', payload: { item: { ...item, reviewCount: -1 } } }).success).toBe(false)
        expect(VOCABULARY_QUICK_REQUEST_TYPES).toEqual(['vocabulary.collect', 'vocabulary.lookup', 'vocabulary.forget', 'vocabulary.match'])
    })
})
