import { describe, expect, it } from 'vitest'
import { contextualLookupRangeSchema, isValidContextualLookup, normalizeContextualLookupRange, sameContextualLookup } from './contextual-lookup'
import { translationClientMessageV1Schema } from './translation-port'
import { historyItemV1Schema } from './history'
import { workbenchSnapshotSchema } from './workbench'

const text = 'The bank lends money beside the river bank.'
const range = { start: 4, end: 8 }
const payload = { text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'translate', contextualLookup: range }
const history = { outputRenderingFormat: 'inherit', ...payload, schemaVersion: 1, id: 'h1', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, favorite: false, result: 'A contextual meaning.', actionName: 'Translate', providerId: 'p', providerName: 'Provider', modelId: 'm', surface: 'workbench' }
const snapshot = { outputRenderingFormat: 'inherit' as const, ...payload, result: 'A contextual meaning.', status: 'completed' }
const start = (value: unknown) => translationClientMessageV1Schema.safeParse({ version: 1, type: 'translation.start', requestId: 'r1', payload: value })

describe('canonical context lookup ranges', () => {
    it.each([
        ['English occurrence', text, 4, 8],
        ['another occurrence', text, text.lastIndexOf('bank'), text.lastIndexOf('bank') + 4],
        ['phrase', 'Enjoy ice cream today.', 6, 15],
        ['hyphen', 'A state-of-the-art system.', 2, 18],
        ['number', 'Order 12345 today.', 6, 11],
        ['Chinese', '今天的银行营业。', 3, 5],
        ['astral letter and combining mark', 'A 𐐀́ example.', 2, 5],
        ['lone surrogate in context', '\ud800 bank later', 2, 6],
        ['100 code points', `X ${'𐐀'.repeat(100)} Y`, 2, 202],
        ['20000 code point source', `bank ${'𐐀'.repeat(19_995)}`, 0, 4],
    ] as const)('accepts %s', (_name, source, start, end) => {
        expect(isValidContextualLookup(source, { start, end })).toBe(true)
        expect(normalizeContextualLookupRange(source, start, end)).toEqual({ start, end })
    })

    it('trims only selected edges and preserves source and UTF-16 offsets', () => {
        const source = '𐐀\n  bank \t!'
        expect(normalizeContextualLookupRange(source, 3, 11)).toEqual({ start: 5, end: 9 })
        expect(isValidContextualLookup(source, { start: 3, end: 11 })).toBe(false)
        expect(source).toBe('𐐀\n  bank \t!')
    })

    it.each([
        ['empty', text, 4, 4], ['reversed', text, 8, 4], ['negative', text, -1, 8],
        ['fraction', text, 4.1, 8], ['NaN', text, NaN, 8], ['infinity', text, 4, Infinity],
        ['out of bounds', text, 4, 100], ['whitespace', 'a   b', 1, 4], ['punctuation', 'a !!! b', 2, 5],
        ['whole input', 'bank', 0, 4], ['equivalent whole input', '  bank  ', 0, 8],
        ['whole trimmed input', '  bank  ', 2, 6], ['split pair start', 'a 𐐀b c', 3, 5], ['split pair end', 'a 𐐀b c', 2, 3],
        ['too long term', `a ${'b'.repeat(101)} c`, 2, 103],
        ['too long source', `bank ${'b'.repeat(19_996)}`, 0, 4], ['cheap text bound', 'b'.repeat(40_001), 0, 4],
        ...['\r', '\n', '\u2028', '\u2029'].map((line) => ['line break', `x a${line}b y`, 2, 5] as const),
    ] as const)('rejects %s without truncating', (_name, source, start, end) => {
        expect(isValidContextualLookup(source, { start, end })).toBe(false)
        expect(normalizeContextualLookupRange(source, start, end)).toBeUndefined()
    })

    it('distinguishes absence and both offsets and strips extra range fields', () => {
        expect(sameContextualLookup(undefined, undefined)).toBe(true)
        expect(sameContextualLookup(range, { ...range })).toBe(true)
        expect(sameContextualLookup(undefined, range)).toBe(false)
        expect(sameContextualLookup(range, { start: 5, end: 8 })).toBe(false)
        expect(sameContextualLookup(range, { start: 4, end: 9 })).toBe(false)
        expect(contextualLookupRangeSchema.parse({ ...range, text: 'ignored' })).toEqual(range)
    })
})

describe('current request, history and snapshot validation', () => {
    it('round-trips an independent whitelisted range at every boundary', () => {
        const parsed = start({ ...payload, contextualLookup: { ...range, secret: 'stripped' }, prompt: 'stripped' })
        expect(parsed.success && parsed.data.type === 'translation.start' && parsed.data.payload).toEqual(payload)
        for (const [schema, value] of [[historyItemV1Schema, history], [workbenchSnapshotSchema, snapshot]] as const) {
            const result = schema.parse(value)
            expect(result.contextualLookup).toEqual(range)
            expect(result.contextualLookup).not.toBe(range)
        }
    })

    it.each([
        null, {}, { start: 4 }, { end: 8 }, { start: '4', end: 8 }, { start: 4, end: 8.5 },
        { start: 3, end: 9 }, { start: 0, end: text.length }, { start: 4, end: 40_001 },
    ])('rejects an existing invalid range everywhere: %j', (contextualLookup) => {
        expect(start({ ...payload, contextualLookup }).success).toBe(false)
        expect(historyItemV1Schema.safeParse({ ...history, contextualLookup }).success).toBe(false)
        expect(workbenchSnapshotSchema.safeParse({ ...snapshot, contextualLookup }).success).toBe(false)
    })

    it.each([undefined, 'polish', 'custom'])('requires explicit Translate at transfer boundaries: %s', (actionId) => {
        expect(start({ ...payload, actionId }).success).toBe(false)
        expect(historyItemV1Schema.safeParse({ ...history, actionId }).success).toBe(false)
        expect(workbenchSnapshotSchema.safeParse({ ...snapshot, actionId }).success).toBe(false)
    })

    it('keeps ordinary business inputs valid without a range', () => {
        expect(start({ ...payload, actionId: 'polish', contextualLookup: undefined }).success).toBe(true)
        expect(workbenchSnapshotSchema.parse({ ...snapshot, text: '', status: 'idle', contextualLookup: undefined }).contextualLookup).toBeUndefined()
        expect(historyItemV1Schema.parse({ ...history, actionId: 'polish', contextualLookup: undefined }).contextualLookup).toBeUndefined()
    })
})
