import { buildWordPreviewPrompt } from '../dictionary/build-word-preview-prompt'
import { describe, expect, it, vi } from 'vitest'
import { isWordLookupTerm as contractTerm } from '@limid/contracts'
import { buildActionPrompt } from '../actions/build-action-prompt'
import { findWordSegment, isWordLookupTerm } from './term'
import { describeWordPreview, encodeWordPreview, parseWordPreview } from './preview'

const valid = { phonetic: '/wɜːd/', meanings: [{ partOfSpeech: 'noun', definition: '  a short meaning  ' }] }
describe('pure word lookup', () => {
    it.each(['US', 'us', 'e\u0301cole', 'العربية', '𐐀𐐁', 'word', 'a'.repeat(100), 'a'.repeat(101), 'one-two', 'two words', 'a\ud800', '123', 'a\u200b'])('mirrors the leaf term predicate for %s', term => expect(isWordLookupTerm(term)).toBe(contractTerm(term)))
    it('preserves repeated occurrence offsets and whole surrogate/combining words', () => {
        const text = 'careful, careful 𐐀𐐁 e\u0301cole العربية.'
        expect(findWordSegment(text, 10)).toEqual({ term: 'careful', start: 9, end: 16 })
        expect(findWordSegment(text, 18)).toEqual({ term: '𐐀𐐁', start: 17, end: 21 })
        expect(findWordSegment(text, 23)?.term).toBe('e\u0301cole')
        expect(findWordSegment(text, 8)).toBeUndefined()
        for (const offset of [-1, .5, text.length]) expect(findWordSegment(text, offset)).toBeUndefined()
    })
    it('fails closed without Intl.Segmenter', () => {
        const old = Intl.Segmenter
        vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined })
        try { expect(isWordLookupTerm('word')).toBe(false); expect(findWordSegment('word', 0)).toBeUndefined(); expect(contractTerm('word')).toBe(false) }
        finally { vi.unstubAllGlobals(); expect(Intl.Segmenter).toBe(old) }
    })
    it('copies only the complete current whitelist, trims definitions, and omits null phonetics in UI data', () => {
        const parsed = parseWordPreview(JSON.stringify({ ...valid, word: 'REPLACE', audio: 'https://example.com', meanings: [{ ...valid.meanings[0], extra: 'secret' }] }))!
        expect(parsed).toEqual({ phonetic: '/wɜːd/', meanings: [{ partOfSpeech: 'noun', definition: 'a short meaning' }] })
        expect(parseWordPreview(encodeWordPreview(parsed))).toEqual(parsed)
        expect(describeWordPreview('original', parsed)).toBe('original\n/wɜːd/\nnoun: a short meaning')
        expect(parseWordPreview(JSON.stringify({ ...valid, phonetic: null }))).not.toHaveProperty('phonetic')
    })
    it.each([
        '', '```json\n' + JSON.stringify(valid) + '\n```', JSON.stringify({ ...valid, phonetic: undefined }), JSON.stringify({ ...valid, phonetic: '' }), JSON.stringify({ ...valid, phonetic: 'a'.repeat(121) }),
        JSON.stringify({ ...valid, meanings: [] }), JSON.stringify({ ...valid, meanings: Array(4).fill(valid.meanings[0]) }),
        JSON.stringify({ ...valid, meanings: [valid.meanings[0], { partOfSpeech: 'wrong', definition: 'discard the whole array' }] }),
        JSON.stringify({ ...valid, meanings: [{ partOfSpeech: 'noun', definition: 'a'.repeat(241) }] }), JSON.stringify({ ...valid, meanings: [{ partOfSpeech: 'noun', definition: 'a\u0000' }] }), ' '.repeat(4097),
        JSON.stringify({ ...valid, phonetic: ' '.repeat(120) + 'a' }),
    ])('rejects broken or oversized previews without salvage: %s', text => expect(parseWordPreview(text)).toBeUndefined())
    it('accepts exact IPA/definition code-point bounds and rejects raw UTF-16 overflow', () => {
        const text = JSON.stringify({ phonetic: '𐐀'.repeat(120), meanings: [{ partOfSpeech: 'other', definition: '𐐀'.repeat(240) }] })
        expect(parseWordPreview(text)).toBeDefined()
        expect(parseWordPreview(JSON.stringify({ ...valid, unknown: 'x'.repeat(4096) }))).toBeUndefined()
    })
    it('forces details with dictionaryMode disabled and isolates the short prompt/user word from parent actions', () => {
        const input = { text: 'careful', sourceLanguage: 'auto', targetLanguage: 'fr', wordLookup: 'details' as const }
        const details = buildActionPrompt(input, undefined, { dictionaryMode: false })
        expect(details[0]?.content).toContain('Word: <word>'); expect(details[0]?.content).toContain('Examples:')
        const preview = buildActionPrompt({ ...input, wordLookup: 'preview' }, undefined, { wordPreviewPrompt: buildWordPreviewPrompt(input) })
        expect(preview[0]?.content).toContain('JSON object'); expect(preview[0]?.content).toContain('French')
        expect(JSON.parse(preview[1]!.content)).toEqual({ word: 'careful' })
        expect(preview[0]?.content).not.toContain('careful')
        expect(() => buildActionPrompt({ ...input, text: 'two words' })).toThrow()
    })
})
