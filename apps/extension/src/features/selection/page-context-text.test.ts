import { describe, expect, it } from 'vitest'
import { normalizePageContextText } from './page-context-text'

describe('page context maps the actual emitted fragments without guessing an occurrence', () => {
    it('normalizes CRLF spanning nodes, NBSP and outer whitespace while keeping the second word and combining text', () => {
        const raw = '  😀e\u0301\r\nThe\u00a0bank and bank.\r\n '
        const start = raw.lastIndexOf('bank')
        expect(normalizePageContextText(['  😀e\u0301\r', '\nThe\u00a0bank and ', 'bank.\r', '\n '], start - 1, start + 4, 'bank'))
            .toEqual({ text: '😀e\u0301\nThe bank and bank.', contextualLookup: { start: 18, end: 22 } })
    })
    it('uses complete Unicode units, supports a numeric phrase, and rejects a different occurrence or a surrogate half', () => {
        expect(normalizePageContextText(['x 😀bank z'], 2, 8, '😀bank')).toEqual({ text: 'x 😀bank z', contextualLookup: { start: 2, end: 8 } })
        expect(normalizePageContextText(['x 42-y z'], 2, 6, '42-y')).toEqual({ text: 'x 42-y z', contextualLookup: { start: 2, end: 6 } })
        expect(normalizePageContextText(['x 😀bank z'], 3, 8, 'bank')).toBe('unavailable')
        expect(normalizePageContextText(['x bank z'], 2, 6, 'fund')).toBe('unavailable')
    })
    it('rejects a whole term, a line break, no-letter choices and extra text above the complete preview limit', () => {
        expect(normalizePageContextText([' \r\nbank\u00a0 '], 3, 7, 'bank')).toBe('no-context')
        expect(normalizePageContextText(['x ba\nnk z'], 2, 7, 'ba\nnk')).toBe('unavailable')
        expect(normalizePageContextText(['x !!! z'], 2, 5, '!!!')).toBe('unavailable')
        for (const size of [2000, 2001]) {
            const text = 'bank ' + 'x'.repeat(size - 5)
            expect(normalizePageContextText([text], 0, 4, 'bank')).toEqual(size === 2000 ? { text, contextualLookup: { start: 0, end: 4 } } : 'too-large')
        }
        const text = '😀'.repeat(1999) + '\u{10428}'
        expect(normalizePageContextText([text], 3998, 4000, '\u{10428}')).toEqual({ text, contextualLookup: { start: 3998, end: 4000 } })
        expect(normalizePageContextText([text + 'x'], 3998, 4000, '\u{10428}')).toBe('too-large')
    })
})
