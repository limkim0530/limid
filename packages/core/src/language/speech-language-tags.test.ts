import { describe, expect, it } from 'vitest'
import { SUPPORTED_LANGUAGE_CODES } from './language-names'
import { speechLanguageTag } from './speech-language-tags'

describe('speechLanguageTag', () => {
    it('adds the region voices are listed under, case-insensitively', () => {
        expect(speechLanguageTag('zh-Hans')).toBe('zh-CN')
        expect(speechLanguageTag('zh-hant')).toBe('zh-TW')
        expect(speechLanguageTag('en')).toBe('en-US')
        expect(speechLanguageTag('ja')).toBe('ja-JP')
        expect(speechLanguageTag('tl')).toBe('fil-PH')
    })

    it('uses the voice tag where the most likely region has none', () => {
        expect(['yue', 'lzh', 'pt', 'ar', 'no', 'sw'].map(speechLanguageTag)).toEqual(['zh-HK', 'zh-CN', 'pt-PT', 'ar-SA', 'nb-NO', 'sw-KE'])
    })

    it('keeps a region the code already has', () => {
        expect(['en-GB', 'pt-BR', 'ar-EG'].map(speechLanguageTag)).toEqual(['en-GB', 'pt-BR', 'ar-EG'])
    })

    it('passes codes without a country and invalid codes through unchanged', () => {
        expect(['eo', 'xx', 'xx-YY', 'not a tag', ''].map(speechLanguageTag)).toEqual(['eo', 'xx', 'xx-YY', 'not a tag', ''])
    })

    it('gives every other language in the prompt list a language and a region', () => {
        for (const code of SUPPORTED_LANGUAGE_CODES.filter((value) => value !== 'eo')) expect(speechLanguageTag(code), code).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/)
    })
})
