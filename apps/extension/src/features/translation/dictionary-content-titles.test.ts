import { SUPPORTED_LANGUAGE_CODES } from '@limid/core'
import { describe, expect, it } from 'vitest'
import { dictionaryContentTitles } from './dictionary-content-titles'

describe('dictionary content title catalog', () => {
    it('covers every supported target without silently using the English fallback', () => {
        const english = dictionaryContentTitles('en')
        for (const code of SUPPORTED_LANGUAGE_CODES) {
            const titles = dictionaryContentTitles(code)
            expect(Object.values(titles), code).toHaveLength(7)
            expect(Object.values(titles).every(value => value.trim().length > 0), code).toBe(true)
            if (code.split('-')[0] === 'en') expect(titles, code).toEqual(english)
            else expect(titles, code).not.toEqual(english)
        }
    })
    it.each([
        ['fr-CA', 'fr'], ['pt-BR', 'pt'], ['ja-JP', 'ja'], ['EN_us', 'en'],
        ['ZH_HANS_CN', 'zh-Hans'], ['zh-CN', 'zh-Hans'], ['zh-Hant-TW', 'zh-Hant'], ['zh-HK', 'zh-Hant'],
    ])('uses the content language for %s and preserves Chinese script', (variant, base) => {
        expect(dictionaryContentTitles(variant)).toEqual(dictionaryContentTitles(base))
        expect(dictionaryContentTitles('zh-Hans').meaningInContext).toBe('语境释义')
        expect(dictionaryContentTitles('zh-Hant').meaningInContext).toBe('語境釋義')
    })
    it.each([undefined, 'auto', 'und', 'unknown', 'xx-YY'])('uses an explicit English fallback for %s', target => {
        expect(dictionaryContentTitles(target)).toEqual(dictionaryContentTitles('en'))
    })
})
