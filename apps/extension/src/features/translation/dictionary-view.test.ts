import { describe, expect, it } from 'vitest'
import { parseInlineSpeechDocument } from '@limid/core/speech'
import { inlineDictionary, inlineExamples } from '../../test-utils/inline-speech'
import { dictionaryRecordText, dictionaryView, type DictionarySpan, type DictionaryView } from './dictionary-view'

function spans(view: DictionaryView): DictionarySpan[] {
    return [view.headword, view.phonetic, view.originalForm, ...view.sections.map(section => section.text),
        ...view.examples.flatMap(example => [example.sentence, example.translation]), view.etymology, view.tail].filter((value): value is DictionarySpan => !!value)
}
function withoutCompletion(view: DictionaryView) {
    const { complete: _complete, wordAnchorId: _word, anchors: _anchors, ...rest } = view
    return { ...rest, examples: view.examples.map(({ anchorId: _anchor, ...example }) => example) }
}
function rawCoverage(raw: string, view: DictionaryView): void {
    const covered = new Set<number>()
    const duplicates: number[] = []
    for (const value of spans(view)) {
        expect(raw.slice(value.start, value.end)).toBe(value.text)
        for (let index = value.start; index < value.end; index += 1) {
            if (covered.has(index)) duplicates.push(index)
            covered.add(index)
        }
    }
    // Only recognized grammar labels, ordinals and outer whitespace outside `tail` may be omitted from display.
    const tailStart = view.tail?.start ?? raw.length
    for (const match of raw.slice(0, tailStart).matchAll(/^(?:Word(?:: |： ?)|Original form(?:: |： ?)|(?:Meanings|Meaning in context|Sentence meaning|Idioms and collocations|Examples|Etymology)(?::|：)|\d{1,2}\.[ ]+|[ ]{0,8}Translation(?:: |： ?))/gm)) {
        for (let index = match.index; index < match.index + match[0].length; index += 1) covered.add(index)
    }
    const missing: number[] = []
    for (let index = 0; index < raw.length; index += 1) if (!/\s/.test(raw[index]!) && !covered.has(index)) missing.push(index)
    expect(duplicates).toEqual([])
    expect(missing, `lost UTF-16 units in ${JSON.stringify(raw)}`).toEqual([])
}

describe('shared dictionary display preserves the raw stream and complete Core grammar', () => {
    for (const { context, originLast } of [{ context: false, originLast: false }, { context: false, originLast: true }, { context: true, originLast: false }]) for (const newline of ['\n', '\r\n', '\r']) {
        it(`${context ? 'context' : originLast ? 'word with the origin last' : 'word'} projects every arriving UTF-16 prefix with ${JSON.stringify(newline)} and keeps its final structure`, () => {
            const raw = inlineDictionary({ word: '机缘𠮷', sentences: ['A real 𠮷 sentence.', 'Another original sentence.'], context, originLast }).replaceAll('\n', newline)
            expect(parseInlineSpeechDocument(raw)).toBeDefined()
            for (let end = 1; end <= raw.length; end += 1) {
                const prefix = raw.slice(0, end), view = dictionaryView(prefix, false)
                expect(view, `prefix ${end}: ${JSON.stringify(prefix)}`).toBeDefined()
                rawCoverage(prefix, view!)
                expect(view!.wordAnchorId).toBeUndefined()
                expect(view!.examples.every(example => !example.anchorId)).toBe(true)
            }
            const final = dictionaryView(raw, true)!, streaming = dictionaryView(raw, false)!
            expect(final.profile).toBe(context ? 'context' : 'word')
            expect(withoutCompletion(final)).toEqual(withoutCompletion(streaming))
            const document = parseInlineSpeechDocument(raw)!
            expect(final.wordAnchorId).toBe(document.anchors.find(anchor => anchor.kind === 'word')?.id)
            for (const example of final.examples) {
                const anchor = document.anchors.find(anchor => anchor.id === example.anchorId)!
                expect([anchor.start, anchor.end, anchor.text]).toEqual([example.sentence.start, example.sentence.end, example.sentence.text])
            }
            expect(context ? final.etymology : final.etymology?.text).toBe(context ? undefined : 'Old English.')
        })
    }
    it('projects every UTF-16 prefix cleanly when technical chars, format drift and partial degradation appear', () => {
        const raw = [
            'Word：single entry',
            '[English] • /ˈsɪŋ.ɡəl ˈɛn.tri/',
            'Meaning in context：单一条目（含 $HOME 与 Array<T>）。',
            'Sentence meaning：',
            '每个压缩包包含 codex-x86_64-unknown-linux-musl，详见 https://example.com/a_b。',
            'Examples：',
            '1. Check `x86_64` build.',
            '  Translation: 检查 `x86_64` 构建。',
            '3. Out-of-order example degrades cleanly.',
            'Extra note.',
        ].join('\n')
        for (let end = 1; end <= raw.length; end += 1) {
            const prefix = raw.slice(0, end), view = dictionaryView(prefix, false)
            expect(view, `prefix ${end}`).toBeDefined()
            rawCoverage(prefix, view!)
        }
        const final = dictionaryView(raw, true)!
        expect(final.tail?.text).toBe('3. Out-of-order example degrades cleanly.\nExtra note.')
        expect(final.examples).toHaveLength(1)
        expect(final.sections.map(s => s.kind)).toEqual(['meaningInContext', 'sentenceMeaning'])
        rawCoverage(raw, final)
    })
    it('keeps unfinished labels and translations verbatim without inventing profile, original form or tail fields', () => {
        const prefix = 'Word: bank\n\nMeaning in con'
        const view = dictionaryView(prefix, false)!
        expect(view.headword?.text).toBe('bank'); expect(view.profile).toBeUndefined()
        expect(view.sections).toEqual([]); expect(view.originalForm).toBeUndefined(); expect(view.tail?.text).toBe('Meaning in con')
        const raw = inlineDictionary({ context: true }), end = raw.indexOf('Translation: ') + 6
        const translation = dictionaryView(raw.slice(0, end), false)!
        expect(translation.tail?.text).toBe('    Transl')
        expect(translation.examples[0]?.translation).toBeUndefined()
        expect(translation.originalForm).toBeUndefined(); expect(translation.etymology).toBeUndefined()
        rawCoverage(raw.slice(0, end), translation)
    })
    it('handles ten real examples, optional IPA and multi-line final bodies without losing the last line', () => {
        const raw = 'Word: 机缘\n\nMeanings:\n真实释义一。\n真实释义二。\n\nExamples:\n\n' + Array.from({ length: 10 }, (_, index) => `${index + 1}. Real sentence ${index + 1}.\n\n    Translation: 第${index + 1}句。`).join('\n\n') + '\n\nEtymology:\n实际词源。\n最终正文。'
        const view = dictionaryView(raw, true)!
        expect(view.phonetic).toBeUndefined(); expect(view.wordAnchorId).toBeUndefined()
        expect(view.sections[0]?.text?.text).toBe('真实释义一。\n真实释义二。')
        expect(view.examples).toHaveLength(10); expect(view.examples[9]?.translation?.text).toBe('第10句。')
        expect(view.etymology?.text).toBe('实际词源。\n最终正文。'); rawCoverage(raw, view)
    })
    it.each([
        inlineExamples, 'Word: run\n\nMeanings:', inlineDictionary().replace('Meanings:', '**Meanings:**'),
        inlineDictionary({ context: true }).replace('Meaning in context:', 'Original form: bank\n\nMeaning in context:'),
        inlineDictionary().replace('run', 'a'.repeat(101)), inlineDictionary({ ipa: 'a'.repeat(121) }),
        inlineDictionary().replace('Old English.', 'A\uD800 broken value.'),
        'Word: run\n\n' + 'a\n'.repeat(1_000), 'a'.repeat(60_001),
    ])('rejects final non-current, malformed or oversized result %# exactly as Core does', raw => {
        expect(dictionaryView(raw, true)).toBeUndefined()
        expect(dictionaryRecordText(raw, '词条：')).toBe(raw)
    })
    it('rejects invalid stream boundaries and limits without widening complete recognition', () => {
        for (const raw of [
            'Word: ' + 'a'.repeat(101), 'Word: run' + ' '.repeat(100),
            'Word: run\uDC00', 'word: run\n\nMeanings:\nBody.',
        ]) expect(dictionaryView(raw, false)).toBeUndefined()
    })
    it('localizes only a valid current Word header for record display while preserving the original value', () => {
        const raw = '\n' + inlineDictionary({ context: true }).replace('Move quickly.', 'Word: bank is quoted inside this meaning.')
        // Reserved nested Word leaves Meaning in context empty and degrades Sentence meaning, so no section survives.
        expect(dictionaryRecordText(raw, '词条：')).toBe(raw)
        const current = '\n' + inlineDictionary({ context: true }).replace('Move quickly.', 'The Word label is ordinary text with codex-x86_64.')
        const displayed = dictionaryRecordText(current, '词条：')
        expect(displayed).toBe(current.replace('Word: run', '词条：run'))
        expect(dictionaryRecordText(current, 'Word: ')).toBe(current)
        const fullwidth = current.replace('Word: run', 'Word：run')
        expect(dictionaryRecordText(fullwidth, '词条：')).toBe(current.replace('Word: run', '词条：run'))
        expect(dictionaryRecordText('Word: ordinary user prose', '词条：')).toBe('Word: ordinary user prose')
        expect(current).toContain('Word: run')
    })
})
