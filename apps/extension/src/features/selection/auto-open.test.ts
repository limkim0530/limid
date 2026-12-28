import { describe, expect, it } from 'vitest'
import { AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS, AUTO_OPEN_MAX_CODE_POINTS, AUTO_OPEN_SETTLE_MS, isAutoOpenEligible, settleDelay, type AutoOpenCandidate } from './auto-open'

const eligible: AutoOpenCandidate = { source: 'pointer', changed: true, inControl: false, inEditable: false, text: 'The quick brown fox.' }

describe('isAutoOpenEligible', () => {
    it.each<[string, Partial<AutoOpenCandidate>, boolean]>([
        ['a fresh pointer selection in page text', {}, true],
        ['a keyboard selection', { source: 'keyboard' }, false],
        ['a click on an unchanged selection', { changed: false }, false],
        ['a selection inside a text control', { inControl: true }, false],
        ['a selection inside an editable region', { inEditable: true }, false],
        ['punctuation and spaces only', { text: '— … !? ,,  ' }, false],
        ['emoji only', { text: '😀 🎉' }, false],
        ['a single CJK character', { text: '字' }, true],
        ['a single digit among symbols', { text: '(1)' }, true],
        ['accented and non-Latin letters', { text: 'Ελληνικά' }, true],
        ['exactly the limit, counted in code points', { text: '😀'.repeat(AUTO_OPEN_MAX_CODE_POINTS - 1) + 'a' }, true],
        ['one code point over the limit', { text: 'a'.repeat(AUTO_OPEN_MAX_CODE_POINTS + 1) }, false],
    ])('%s', (_, change, expected) => {
        expect(isAutoOpenEligible({ ...eligible, ...change })).toBe(expected)
    })

    it('waits longer after a double click so a triple click can replace the word', () => {
        expect(AUTO_OPEN_SETTLE_MS).toBe(300)
        expect(AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS).toBe(500)
        expect(settleDelay({ doubleClick: false })).toBe(AUTO_OPEN_SETTLE_MS)
        expect(settleDelay({ doubleClick: true })).toBe(AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS)
    })
})
