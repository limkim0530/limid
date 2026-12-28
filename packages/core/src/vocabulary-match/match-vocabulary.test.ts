import { describe, expect, it } from 'vitest'
import { createVocabularyMatcher, type VocabularyWord } from './match-vocabulary'

const ZH_EN = { first: 'zh-CN', second: 'en' }
const EN_DE = { first: 'en', second: 'de' }
const en = (...terms: string[]): VocabularyWord[] => terms.map((term) => ({ term, sourceLanguage: 'en' }))

/** The marked parts of the text, exactly as the page wrote them. */
function marked(words: VocabularyWord[], text: string, language = 'en', pair = ZH_EN): string[] {
    const positions = createVocabularyMatcher(words, pair)(text, language)
    const result: string[] = []
    for (let index = 0; index < positions.length; index += 2) result.push(text.slice(positions[index], positions[index + 1]))
    return result
}

describe('createVocabularyMatcher', () => {
    it('finds whole words in any case and returns ascending pairs', () => {
        expect(createVocabularyMatcher(en('art'), ZH_EN)('Art, the start of ART.', 'en')).toEqual([0, 3, 18, 21])
        expect(marked(en('art', 'device'), 'party smart devices artful')).toEqual([])
        expect(marked(en("don't", 'well-known'), "I don't know this well-known word")).toEqual(["don't", 'well-known'])
    })

    it('prefers the longest term and never overlaps', () => {
        expect(marked(en('ice', 'ice cream', 'cream'), 'Ice cream and ice with cream')).toEqual(['Ice cream', 'ice', 'cream'])
        expect(marked(en('a b', 'b c'), 'a b c')).toEqual(['a b'])
    })

    it('matches short terms next to longer ones with the same beginning', () => {
        expect(marked(en('i', 'in', 'inn', 'inner'), 'I in inn inner inne')).toEqual(['I', 'in', 'inn', 'inner'])
    })

    it('lets one space of a phrase stand for line breaks and several spaces', () => {
        const text = '  take\n      care   of  it'
        expect(marked(en('take care of'), text)).toEqual(['take\n      care   of'])
        expect(createVocabularyMatcher(en('it'), ZH_EN)(text, 'en')).toEqual([text.length - 2, text.length])
        expect(marked(en('take care'), 'takecare')).toEqual([])
    })

    it('keeps positions when lower case would change the length', () => {
        const text = 'İİ device'
        expect(createVocabularyMatcher(en('device'), ZH_EN)(text, 'en')).toEqual([3, 9])
    })

    it('uses word segmentation for Chinese and Japanese', () => {
        const zh = (term: string): VocabularyWord[] => [{ term, sourceLanguage: 'zh-CN' }]
        expect(marked(zh('设备'), '这台设备很好，新设备更好。', 'zh')).toEqual(['设备', '设备'])
        // 市长 crosses the boundary of 南京市 and 长江大桥.
        expect(marked(zh('市长'), '南京市长江大桥', 'zh')).toEqual([])
        expect(marked([{ term: '経済', sourceLanguage: 'ja' }], '日本の経済は成長した。', 'ja')).toEqual(['経済'])
    })

    it('treats regional and writing variants as one language', () => {
        expect(marked([{ term: 'colour', sourceLanguage: 'en-GB' }], 'colour', 'en-US')).toEqual(['colour'])
        expect(marked([{ term: '設備', sourceLanguage: 'zh-TW' }], '這台設備', 'zh-Hans')).toEqual(['設備'])
    })

    it('keeps the same spelling in two languages apart', () => {
        const german: VocabularyWord[] = [{ term: 'Gift', sourceLanguage: 'de' }]
        expect(marked(german, 'A gift for you', 'en', EN_DE)).toEqual([])
        expect(marked(german, 'Das Gift wirkt', 'de', EN_DE)).toEqual(['Gift'])
        expect(marked([...german, ...en('gift')], 'A gift for you', 'en', EN_DE)).toEqual(['gift'])
    })

    it('falls back to a shorter term when the longest one is in another language', () => {
        expect(marked([{ term: 'gift shop', sourceLanguage: 'de' }, ...en('gift')], 'the gift shop', 'en', EN_DE)).toEqual(['gift'])
    })

    it('resolves a word in another script like saving does', () => {
        expect(marked(en('device'), '这台 device 很好', 'zh')).toEqual(['device'])
        expect(marked([{ term: '设备', sourceLanguage: 'zh-CN' }], 'The word 设备 means device', 'en')).toEqual(['设备'])
        // French text claims the word although it is saved as English.
        expect(marked(en('table'), 'une table ronde', 'fr')).toEqual([])
    })

    it('uses the only language of the pair with this script when the page language is unknown', () => {
        const enJa = { first: 'en', second: 'ja' }
        expect(marked(en('device'), 'a device', 'auto', enJa)).toEqual(['device'])
        expect(marked(en('device'), 'a device', 'xx-unknown', enJa)).toEqual(['device'])
        expect(marked(en('gift'), 'a gift', 'auto', EN_DE)).toEqual([])
    })

    it('settles an entry saved with an unknown language by the same rule', () => {
        const unknown: VocabularyWord[] = [{ term: 'gift', sourceLanguage: 'auto' }]
        expect(marked(unknown, 'a gift', 'en', ZH_EN)).toEqual(['gift'])
        expect(marked(unknown, 'a gift', 'en', EN_DE)).toEqual([])
    })

    it('answers an empty vocabulary and empty text', () => {
        expect(createVocabularyMatcher([], ZH_EN)('text', 'en')).toEqual([])
        expect(createVocabularyMatcher(en('text'), ZH_EN)('', 'en')).toEqual([])
    })

    it('finds the same words in a large vocabulary', () => {
        const words = en(...Array.from({ length: 10_000 }, (_, index) => `con${index.toString(36)}`), 'device')
        expect(marked(words, `conzz ${'word '.repeat(2_000)}con1 device`)).toEqual(['conzz', 'con1', 'device'])
    })
})
