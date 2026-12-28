import { describe, expect, it } from 'vitest'
import { isCollectableTerm, MAX_VOCABULARY_TERM_CODE_POINTS, normalizeTerm } from './normalize-term'

describe('normalizeTerm', () => {
    it('trims, collapses whitespace and applies NFC', () => {
        expect(normalizeTerm('  ice   cream \t')).toBe('ice cream')
        expect(normalizeTerm('état')).toBe('état')
        expect(normalizeTerm('a\nb')).toBe('a b')
    })
})

describe('isCollectableTerm', () => {
    it('accepts words, phrases and idioms on one line', () => {
        for (const text of ['hello', ' ice cream ', 'break a leg', '你好', 'x'.repeat(MAX_VOCABULARY_TERM_CODE_POINTS), '字'.repeat(MAX_VOCABULARY_TERM_CODE_POINTS), '😀'.repeat(MAX_VOCABULARY_TERM_CODE_POINTS)]) {
            expect(isCollectableTerm(text), text).toBe(true)
        }
    })

    it('rejects empty text, line breaks inside the text and terms beyond the limit', () => {
        for (const text of ['', '   ', 'line one\nline two', 'a\r\nb', 'x'.repeat(MAX_VOCABULARY_TERM_CODE_POINTS + 1), '😀'.repeat(MAX_VOCABULARY_TERM_CODE_POINTS + 1)]) {
            expect(isCollectableTerm(text), JSON.stringify(text)).toBe(false)
        }
        // A trailing newline is only surrounding whitespace.
        expect(isCollectableTerm('hello\n')).toBe(true)
    })
})
