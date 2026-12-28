import { quickDisplayKeySelection } from '../contextual-lookup/display-selection'
import { isValidContextualLookup, MAX_CONTEXTUAL_TERM_CODE_POINTS, normalizeContextualLookupRange } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { normalizeQuickLookup, QUICK_CONTEXTUAL_TERM_LIMIT, validQuickLookup } from './quick-contextual-lookup'
import { quickLookupFromDisplay as displayLookup, quickSourceDisplay } from '../contextual-lookup/quick-display-lookup'

const quickLookupFromDisplay = (text: string, shown: string, start: number, end: number) => displayLookup(text, shown, start, end,
    (rawStart, rawEnd) => normalizeQuickLookup(text, rawStart, rawEnd))

describe('Quick original-text ranges agree with the actual leaf contract', () => {
    it('uses the current term limit', () => { expect(QUICK_CONTEXTUAL_TERM_LIMIT).toBe(MAX_CONTEXTUAL_TERM_CODE_POINTS) })

    const cases: [string, number, number][] = [
        ['The bank and bank.', 4, 8], ['The bank and bank.', 13, 17],
        ['The\u00a0 bank \u2003is open.', 3, 11], ['prefix e\u0301 suffix', 7, 9],
        ['prefix \ud800a suffix', 7, 9], ['prefix 中文 suffix', 7, 9], ['x 42-y z', 2, 6],
        ['x ' + 'a'.repeat(100) + ' z', 2, 102], ['x ' + 'a'.repeat(101) + ' z', 2, 103],
        ['x ' + '😀'.repeat(99) + 'a z', 2, 201], ['x 😀a z', 3, 5], ['x a😀 z', 2, 4],
        ['x 😀a z', 2, 5], ['x a z', 2, 3], ['  bank  ', 2, 6], ['  bank  ', 0, 8],
        ['x !!! z', 2, 5], ['x   z', 1, 4], ['x a\nb z', 2, 5], ['x a\rb z', 2, 5],
        ['x a\u2028b z', 2, 5], ['x a\u2029b z', 2, 5], ['x a z', -1, 2], ['x a z', 2, 6],
        ['x a z', 2.1, 3], ['x a z', 2, NaN], ['x a z', 2, 2], ['', 0, 1],
        ['a'.repeat(19_997) + ' x ', 19_998, 19_999], ['a'.repeat(19_998) + ' x ', 19_999, 20_000],
        ['😀'.repeat(19_998) + ' x', 39_997, 39_998], ['😀'.repeat(19_999) + ' x', 39_999, 40_000],
        ['😀'.repeat(20_000) + 'x', 40_000, 40_001],
    ]
    it.each(cases.map(([text, start, end], index) => ({ text, start, end, index })))('matches normalization and strict validation at risk boundary $index', ({ text, start, end }) => {
        const expected = normalizeContextualLookupRange(text, start, end)
        const actual = normalizeQuickLookup(text, start, end)
        expect(actual).toEqual(expected)
        const range = { start, end }
        expect(validQuickLookup(text, range)).toBe(isValidContextualLookup(text, range))
    })

    it.each(['\n', '\r\n', '\r'])('maps both occurrences after %j and keeps original text byte-for-byte', (newline) => {
        const text = `😀 prefix${newline}The bank is open${newline}beside bank today.`, original = text
        const displayed = quickSourceDisplay(text)
        for (const displayStart of [displayed.indexOf('bank'), displayed.lastIndexOf('bank')]) {
            const expectedStart = displayStart === displayed.indexOf('bank') ? text.indexOf('bank') : text.lastIndexOf('bank')
            expect(quickLookupFromDisplay(text, displayed, displayStart - 1, displayStart + 5)).toEqual({ start: expectedStart, end: expectedStart + 4 })
        }
        expect(text).toBe(original)
    })

    it('handles a range adjacent to CRLF without widening the selected word', () => {
        const text = 'a\r\nbank\r\nz', displayed = quickSourceDisplay(text)
        expect(displayed).toBe('a\nbank\nz')
        expect(quickLookupFromDisplay(text, displayed, 1, 7)).toEqual({ start: 3, end: 7 })
        expect(quickLookupFromDisplay(text, displayed, 2, 6)).toEqual({ start: 3, end: 7 })
    })

    it('rejects a changed display, bad offsets and surrogate halves rather than guessing a source range', () => {
        const text = '😀\r\nA bank.', displayed = quickSourceDisplay(text)
        expect(quickLookupFromDisplay(text, displayed.replace('bank', 'fund'), 5, 9)).toBeUndefined()
        for (const [start, end] of [[-1, 3], [1, 3], [5, 99], [5.5, 7], [5, 5], [NaN, 7]]) expect(quickLookupFromDisplay(text, displayed, start!, end!)).toBeUndefined()
    })
})

describe('readonly keyboard selection changes no source text', () => {
    const text = 'a😀e\u0301\n中文'
    it('moves and extends across complete emoji and combining graphemes with a stable anchor', () => {
        expect(quickDisplayKeySelection(text, { start: 1, end: 1, direction: 'none' }, 'ArrowRight', false, false)).toEqual({ start: 3, end: 3, direction: 'none' })
        expect(quickDisplayKeySelection(text, { start: 1, end: 1, direction: 'none' }, 'ArrowRight', true, false)).toEqual({ start: 1, end: 3, direction: 'forward' })
        expect(quickDisplayKeySelection(text, { start: 1, end: 3, direction: 'forward' }, 'ArrowRight', true, false)).toEqual({ start: 1, end: 5, direction: 'forward' })
        expect(quickDisplayKeySelection(text, { start: 1, end: 3, direction: 'backward' }, 'ArrowLeft', true, false)).toEqual({ start: 0, end: 3, direction: 'backward' })
        expect(quickDisplayKeySelection(text, { start: 1, end: 3, direction: 'forward' }, 'ArrowLeft', true, false)).toEqual({ start: 1, end: 1, direction: 'forward' })
        expect(quickDisplayKeySelection(text, { start: 1, end: 3, direction: 'backward' }, 'ArrowRight', false, false)).toEqual({ start: 3, end: 3, direction: 'none' })
    })
    it('uses hard line boundaries, whole-source command bounds and explicit select all', () => {
        const caret = { start: 7, end: 7, direction: 'none' as const }
        expect(quickDisplayKeySelection(text, caret, 'Home', false, false)?.start).toBe(6)
        expect(quickDisplayKeySelection(text, caret, 'End', false, false)?.end).toBe(8)
        expect(quickDisplayKeySelection(text, caret, 'Home', true, true)).toEqual({ start: 0, end: 7, direction: 'backward' })
        expect(quickDisplayKeySelection(text, caret, 'End', true, true)).toEqual({ start: 7, end: 8, direction: 'forward' })
        expect(quickDisplayKeySelection(text, caret, 'a', false, true)).toEqual({ start: 0, end: 8, direction: 'forward' })
        expect(quickDisplayKeySelection('\na', { start: 0, end: 0, direction: 'none' }, 'Home', false, false)?.start).toBe(0)
    })
    it.each(['Tab', 'Enter', '[', ']', 'ArrowUp', 'ArrowDown', 'a'])('does not reinterpret %s as a selection or query command', key => {
        expect(quickDisplayKeySelection(text, { start: 1, end: 1, direction: 'none' }, key, false, false)).toBeUndefined()
    })
    it('rejects invalid offsets and leaves modified horizontal commands to the browser', () => {
        expect(quickDisplayKeySelection(text, { start: -1, end: 0, direction: 'none' }, 'ArrowRight', true, false)).toBeUndefined()
        expect(quickDisplayKeySelection(text, { start: 1, end: 2, direction: 'forward' }, 'ArrowRight', true, true)).toBeUndefined()
    })
})
