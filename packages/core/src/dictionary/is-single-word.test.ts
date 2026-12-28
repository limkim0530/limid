import { describe, expect, it } from 'vitest'
import { isSingleWord } from './is-single-word'

describe('isSingleWord', () => {
    it('accepts one word in Latin, accented and CJK scripts', () => {
        for (const word of ['hello', 'Hello', 'état', 'naïve', 'straße', '你好', 'こんにちは', '단어', 'слово', "don't"]) {
            expect(isSingleWord(word), word).toBe(true)
        }
    })

    it('trims surrounding whitespace only', () => {
        expect(isSingleWord('  hello\n')).toBe(true)
        expect(isSingleWord('   ')).toBe(false)
        expect(isSingleWord('')).toBe(false)
    })

    it('rejects phrases, sentences, punctuation and multi-line text', () => {
        for (const text of ['ice cream', 'hello.', 'hello, world', 'a\nb', '(word)', 'word!', 'e-mail', '翻译 引擎', '1 2', '"quoted"']) {
            expect(isSingleWord(text), JSON.stringify(text)).toBe(false)
        }
    })

    it('is false when no segmenter is available', () => {
        const original = Intl.Segmenter
        Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true })
        try {
            expect(isSingleWord('hello')).toBe(false)
        } finally {
            Object.defineProperty(Intl, 'Segmenter', { value: original, configurable: true })
        }
    })
})
