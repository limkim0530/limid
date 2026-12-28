import { MAX_HISTORY_RESULT_LENGTH, MAX_TRANSLATION_TEXT_CODE_POINTS } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { QUICK_RESULT_LIMIT, QUICK_SELECTION_LIMIT } from './QuickTranslationRoot'

describe('QUICK_RESULT_LIMIT', () => {
    it('mirrors the contracts limit the Quick UI cannot import by value', () => {
        expect(QUICK_RESULT_LIMIT).toBe(MAX_HISTORY_RESULT_LENGTH)
    })
})

describe('QUICK_SELECTION_LIMIT', () => {
    it('mirrors the translation text limit the kernel cuts selections at', () => {
        expect(QUICK_SELECTION_LIMIT).toBe(MAX_TRANSLATION_TEXT_CODE_POINTS)
    })
})
