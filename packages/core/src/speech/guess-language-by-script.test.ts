import { describe, expect, it } from 'vitest'
import { guessLanguageByScript } from './guess-language-by-script'

describe('guessLanguageByScript', () => {
    it('guesses by dominant script', () => {
        expect(guessLanguageByScript('The quick brown fox')).toBe('en')
        expect(guessLanguageByScript('敏捷的棕色狐狸')).toBe('zh-Hans')
        expect(guessLanguageByScript('素早い茶色の狐')).toBe('ja')
        expect(guessLanguageByScript('빠른 갈색 여우')).toBe('ko')
        expect(guessLanguageByScript('Быстрая лиса')).toBe('ru')
        expect(guessLanguageByScript('الثعلب السريع')).toBe('ar')
        expect(guessLanguageByScript('השועל המהיר')).toBe('he')
        expect(guessLanguageByScript('สุนัขจิ้งจอก')).toBe('th')
        expect(guessLanguageByScript('तेज़ लोमड़ी')).toBe('hi')
        expect(guessLanguageByScript('Γρήγορη αλεπού')).toBe('el')
    })

    it('returns undefined for digits, punctuation or empty text', () => {
        expect(guessLanguageByScript('')).toBeUndefined()
        expect(guessLanguageByScript('12345 !? ...')).toBeUndefined()
    })

    it('lets the majority script win in mixed text', () => {
        expect(guessLanguageByScript('使用 API 进行翻译的示例文本')).toBe('zh-Hans')
        expect(guessLanguageByScript('Use the 翻译 button to translate the paragraph')).toBe('en')
    })

    it('treats kanji plus kana as Japanese', () => {
        expect(guessLanguageByScript('東京都に住んでいます')).toBe('ja')
    })
})
