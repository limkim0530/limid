import { describe, expect, it } from 'vitest'
import { parseDictionaryDocument, type DictionaryDocument, type DictionarySpan } from './parse-dictionary-document'

/** `originLast` is the order that entries had in 0.1.0; saved results still have it. */
function makeDictionary({ word = 'run', ipa = 'rʌn', sentences = ['I run (with friends).', 'Run again.', 'Run again.'], translations = true, context = false, originLast = false } = {}): string {
    return [
        `Word: ${word}`, '', ...(ipa ? [`[English] · /${ipa}/`, ''] : []),
        ...(context ? ['Meaning in context:', 'Move quickly.', '', 'Sentence meaning:', 'The runner moves.', '', 'Idioms and collocations:', 'None apply.', ''] : ['Original form: run', '', 'Meanings:', '[verb] Move quickly.', '']),
        ...(context || originLast ? [] : ['Etymology:', 'Old English.', '']),
        'Examples:', '',
        ...sentences.flatMap((sentence, index) => [`${index + 1}. ${sentence}`, '', ...(translations ? [`    Translation: 译文 ${index + 1}。`, ''] : [])]),
        ...(!context && originLast ? ['Etymology:', 'Old English.'] : []),
    ].join('\n')
}

function spans(doc: DictionaryDocument): DictionarySpan[] {
    return [doc.headword, doc.phonetic, doc.originalForm, ...doc.sections.map(section => section.text),
        ...doc.examples.flatMap(example => [example.sentence, example.translation]), doc.etymology, doc.tail].filter((value): value is DictionarySpan => !!value)
}

function withoutCompletion(doc: DictionaryDocument) {
    const { complete: _complete, wordAnchorId: _word, anchors: _anchors, ...rest } = doc
    return { ...rest, examples: doc.examples.map(({ anchorId: _anchor, ...example }) => example) }
}

function assertRawCoverage(raw: string, doc: DictionaryDocument): void {
    const covered = new Set<number>()
    const duplicates: number[] = []
    for (const value of spans(doc)) {
        expect(raw.slice(value.start, value.end)).toBe(value.text)
        for (let index = value.start; index < value.end; index += 1) {
            if (covered.has(index)) duplicates.push(index)
            covered.add(index)
        }
    }
    const tailStart = doc.tail?.start ?? raw.length
    for (const match of raw.slice(0, tailStart).matchAll(/^(?:Word(?:: |： ?)|Original form(?:: |： ?)|(?:Meanings|Meaning in context|Sentence meaning|Idioms and collocations|Examples|Etymology)(?::|：)|\d{1,2}\.[ ]+|[ ]{0,8}Translation(?:: |： ?))/gm)) {
        for (let index = match.index; index < match.index + match[0].length; index += 1) covered.add(index)
    }
    const missing: number[] = []
    for (let index = 0; index < raw.length; index += 1) if (!/\s/.test(raw[index]!) && !covered.has(index)) missing.push(index)
    expect(duplicates).toEqual([])
    expect(missing, `lost UTF-16 units in ${JSON.stringify(raw)}`).toEqual([])
}

describe('parseDictionaryDocument', () => {
    for (const { context, originLast } of [{ context: false, originLast: false }, { context: false, originLast: true }, { context: true, originLast: false }]) for (const newline of ['\n', '\r\n', '\r']) {
        it(`projects every UTF-16 prefix for ${context ? 'context' : originLast ? 'word with the origin last' : 'word'} with ${JSON.stringify(newline)} and matches final structure`, () => {
            const raw = makeDictionary({ word: '机缘𠮷', sentences: ['A real 𠮷 sentence.', 'Another sentence.'], context, originLast }).replaceAll('\n', newline)
            for (let end = 1; end <= raw.length; end += 1) {
                const prefix = raw.slice(0, end)
                const doc = parseDictionaryDocument(prefix, false)
                expect(doc, `prefix ${end}: ${JSON.stringify(prefix)}`).toBeDefined()
                assertRawCoverage(prefix, doc!)
                expect(doc!.anchors).toEqual([])
                expect(doc!.wordAnchorId).toBeUndefined()
                expect(doc!.examples.every(example => !example.anchorId)).toBe(true)
            }
            const final = parseDictionaryDocument(raw, true)!
            const streaming = parseDictionaryDocument(raw, false)!
            expect(final.profile).toBe(context ? 'context' : 'word')
            expect(withoutCompletion(final)).toEqual(withoutCompletion(streaming))
            expect(final.anchors).toHaveLength(3)
            expect(final.wordAnchorId).toBe(final.anchors[0]?.id)
        })
    }

    it('accepts technical and web characters in non-Markdown dictionary cards without degrading', () => {
        const raw = [
            'Word: single_entry',
            '',
            '[English] · /ˈsɪŋ.ɡəl ˈɛn.tri/',
            '',
            'Meaning in context:',
            'A single `entry` in $HOME/codex-x86_64-unknown-linux-musl (e.g. Array<T> | C:\\path & user@example.com).',
            '',
            'Sentence meaning:',
            '每个压缩包都包含一个单一的条目，例如 codex-x86_64-unknown-linux-musl，可参考 https://example.com/a_b?x=1&y=2 与 2 * 3。',
            '',
            'Idioms and collocations:',
            '__init__ & <script>literal</script> &amp; snake_case.',
            '',
            'Examples:',
            '',
            '1. Run `codex-x86_64-unknown-linux-musl` from $HOME | bin.',
            '',
            '    Translation: 从 $HOME | bin 运行 `codex-x86_64-unknown-linux-musl`。',
        ].join('\n')

        const doc = parseDictionaryDocument(raw, true)!
        expect(doc).toBeDefined()
        expect(doc.profile).toBe('context')
        expect(doc.tail).toBeUndefined()
        expect(doc.headword?.text).toBe('single_entry')
        expect(doc.sections.map(s => s.kind)).toEqual(['meaningInContext', 'sentenceMeaning', 'idioms'])
        expect(doc.sections[1]?.text?.text).toContain('codex-x86_64-unknown-linux-musl')
        expect(doc.examples).toHaveLength(1)
        expect(doc.examples[0]?.sentence.text).toBe('Run `codex-x86_64-unknown-linux-musl` from $HOME | bin.')
        expect(doc.anchors).toHaveLength(2)
        assertRawCoverage(raw, doc)
    })

    it('tolerates missing blank lines, fullwidth colons, inline bodies, bullet separator, variable Translation indent, mixed translations and omitted optional sections', () => {
        const raw = [
            'Word：single entry   ',
            '[English] • /ˈsɪŋ.ɡəl ˈɛn.tri/ ',
            'Meaning in context： 单一条目。',
            'Sentence meaning：第一行句意。',
            '第二行句意。',
            'Examples：',
            '1. First example.',
            '  Translation: 第一句译文。',
            '2. Second example without translation.',
            '3. Third example.',
            'Translation：第三句无缩进全角冒号译文。',
        ].join('\n')

        const doc = parseDictionaryDocument(raw, true)!
        expect(doc).toBeDefined()
        expect(doc.profile).toBe('context')
        expect(doc.tail).toBeUndefined()
        expect(doc.headword?.text).toBe('single entry')
        expect(doc.phonetic?.text).toBe('[English] • /ˈsɪŋ.ɡəl ˈɛn.tri/')
        expect(doc.sections).toHaveLength(2)
        expect(doc.sections[0]?.text?.text).toBe('单一条目。')
        expect(doc.sections[1]?.text?.text).toBe('第一行句意。\n第二行句意。')
        expect(doc.examples).toHaveLength(3)
        expect(doc.examples[0]?.translation?.text).toBe('第一句译文。')
        expect(doc.examples[1]?.translation).toBeUndefined()
        expect(doc.examples[2]?.translation?.text).toBe('第三句无缩进全角冒号译文。')
        expect(doc.anchors).toHaveLength(4)
        assertRawCoverage(raw, doc)
    })

    it('accepts bracketless phonetic lines like Chinese (Mandarin) · /yuánshēng/ across every streaming prefix', () => {
        const raw = [
            'Word: 原生',
            '',
            'Chinese (Mandarin) · /yuánshēng/',
            '',
            'Meanings:',
            '[adjective] Native; naturally occurring or originating in a particular place / 原本生长或存在于某地的；本土的',
            '[noun] Native-born person; someone born in a place / 土生土长的人',
            '',
            'Examples:',
            '',
            '1. 这种植物原生于热带地区。',
            '',
            '    Translation: This plant is native to tropical regions.',
            '',
            '2. 他是这座城市的原生居民。',
            '',
            '    Translation: He is a native-born resident of this city.',
            '',
            'Etymology:',
            '原 combines the sense "original" with 生, meaning "to be born."',
        ].join('\n')

        for (let end = 1; end <= raw.length; end += 1) {
            const prefix = raw.slice(0, end)
            const streaming = parseDictionaryDocument(prefix, false)
            expect(streaming, `prefix ${end}: ${JSON.stringify(prefix)}`).toBeDefined()
            assertRawCoverage(prefix, streaming!)
        }
        const final = parseDictionaryDocument(raw, true)!
        expect(final).toBeDefined()
        expect(final.profile).toBe('word')
        expect(final.headword?.text).toBe('原生')
        expect(final.phonetic?.text).toBe('Chinese (Mandarin) · /yuánshēng/')
        expect(final.sections).toHaveLength(1)
        expect(final.examples).toHaveLength(2)
        expect(final.etymology?.text).toContain('原 combines')
        expect(final.tail).toBeUndefined()
        expect(final.anchors).toHaveLength(3)
        expect(final.wordAnchorId).toBe(final.anchors[0]?.id)
        assertRawCoverage(raw, final)
    })

    it('allows word profile with inline Etymology, omitted phonetic/Original form/Examples, or omitted Etymology', () => {
        const minimal = 'Word: bank\nMeanings:\n[noun] A financial institution.'
        const minimalDoc = parseDictionaryDocument(minimal, true)!
        expect(minimalDoc.profile).toBe('word')
        expect(minimalDoc.sections[0]?.text?.text).toBe('[noun] A financial institution.')
        expect(minimalDoc.examples).toEqual([])
        expect(minimalDoc.etymology).toBeUndefined()
        expect(minimalDoc.tail).toBeUndefined()
        assertRawCoverage(minimal, minimalDoc)

        const withInlineEtym = 'Word: bank\nMeanings: [noun] Shore.\nEtymology: From Proto-Germanic *bankiz.'
        const etymDoc = parseDictionaryDocument(withInlineEtym, true)!
        expect(etymDoc.etymology?.text).toBe('From Proto-Germanic *bankiz.')
        expect(etymDoc.tail).toBeUndefined()
        assertRawCoverage(withInlineEtym, etymDoc)
    })

    it('partially degrades malformed trailing examples, bullet lists, and closing notes into tail without losing prior anchors', () => {
        const badThird = [
            'Word: run',
            '',
            '[English] · /rʌn/',
            '',
            'Meanings:',
            '[verb] Move quickly.',
            '',
            'Examples:',
            '1. First valid sentence.',
            '    Translation: 第一句。',
            '2. Second valid sentence.',
            '4. Skipped number sentence.',
            'Note: Extra closing remark.',
        ].join('\n')
        const badThirdDoc = parseDictionaryDocument(badThird, true)!
        expect(badThirdDoc.profile).toBe('word')
        expect(badThirdDoc.headword?.text).toBe('run')
        expect(badThirdDoc.sections[0]?.text?.text).toBe('[verb] Move quickly.')
        expect(badThirdDoc.examples).toHaveLength(2)
        expect(badThirdDoc.anchors).toHaveLength(3)
        expect(badThirdDoc.tail?.text).toBe('4. Skipped number sentence.\nNote: Extra closing remark.')
        assertRawCoverage(badThird, badThirdDoc)

        const bulletExamples = 'Word: run\n\nMeaning in context:\nMove.\n\nExamples:\n- Bullet one\n- Bullet two'
        const bulletDoc = parseDictionaryDocument(bulletExamples, true)!
        expect(bulletDoc.examples).toEqual([])
        expect(bulletDoc.anchors).toEqual([])
        expect(bulletDoc.tail?.text).toBe('Examples:\n- Bullet one\n- Bullet two')
        assertRawCoverage(bulletExamples, bulletDoc)

        const trailingNote = makeDictionary({ context: true }) + '\n\nNote: Hope this helps!'
        const noteDoc = parseDictionaryDocument(trailingNote, true)!
        expect(noteDoc.examples).toHaveLength(3)
        expect(noteDoc.anchors).toHaveLength(4)
        expect(noteDoc.tail?.text).toBe('Note: Hope this helps!')
        assertRawCoverage(trailingNote, noteDoc)

        const emptyEtymology = makeDictionary({ originLast: true }).replace('Old English.', '')
        const emptyEtymDoc = parseDictionaryDocument(emptyEtymology, true)!
        expect(emptyEtymDoc.examples).toHaveLength(3)
        expect(emptyEtymDoc.etymology).toBeUndefined()
        expect(emptyEtymDoc.tail?.text).toBe('Etymology:')
        assertRawCoverage(emptyEtymology, emptyEtymDoc)
    })

    it('reads the same entry whether the word origin comes before or after the examples', () => {
        const values = (raw: string) => {
            const doc = parseDictionaryDocument(raw, true)!
            assertRawCoverage(raw, doc)
            return { sections: doc.sections.map(section => section.text?.text), etymology: doc.etymology?.text, examples: doc.examples.map(example => [example.sentence.text, example.translation?.text]), anchors: doc.anchors.map(anchor => anchor.text), tail: doc.tail?.text }
        }
        const first = values(makeDictionary())
        expect(first).toMatchObject({ sections: ['[verb] Move quickly.'], etymology: 'Old English.', tail: undefined })
        expect(first.examples).toHaveLength(3)
        expect(values(makeDictionary({ originLast: true }))).toEqual(first)
    })

    it('keeps the examples when the word origin before them is empty, inline, on several lines or given twice', () => {
        const empty = makeDictionary().replace('Old English.\n', '')
        const emptyDoc = parseDictionaryDocument(empty, true)!
        expect(emptyDoc.etymology).toBeUndefined(); expect(emptyDoc.examples).toHaveLength(3); expect(emptyDoc.tail).toBeUndefined()
        assertRawCoverage(empty, emptyDoc)

        const inline = makeDictionary().replace('Etymology:\nOld English.', 'Etymology：Old English.\nEarlier Germanic.')
        const inlineDoc = parseDictionaryDocument(inline, true)!
        expect(inlineDoc.etymology?.text).toBe('Old English.\nEarlier Germanic.'); expect(inlineDoc.examples).toHaveLength(3)
        assertRawCoverage(inline, inlineDoc)

        const twice = makeDictionary() + '\n\nEtymology:\nOld Norse.'
        const twiceDoc = parseDictionaryDocument(twice, true)!
        expect(twiceDoc.etymology?.text).toBe('Old English.'); expect(twiceDoc.examples).toHaveLength(3)
        expect(twiceDoc.tail?.text).toBe('Etymology:\nOld Norse.')
        assertRawCoverage(twice, twiceDoc)

        const withoutExamples = 'Word: bank\nMeanings: [noun] Shore.\nEtymology:'
        const withoutExamplesDoc = parseDictionaryDocument(withoutExamples, true)!
        expect(withoutExamplesDoc.etymology).toBeUndefined(); expect(withoutExamplesDoc.tail?.text).toBe('Etymology:')
        assertRawCoverage(withoutExamples, withoutExamplesDoc)
    })

    it.each([
        'Some ordinary prose.',
        'Word: ordinary user prose',
        'word: run\n\nMeanings:\nVerb.',
        'Word:  run\n\nMeanings:\nVerb.',
        'Word: <word>\n\nMeanings:\nVerb.',
        'Word: N/A\n\nMeanings:\nVerb.',
        'Word: ' + 'a'.repeat(101) + '\n\nMeanings:\nVerb.',
        'Word: run' + ' '.repeat(100) + '\n\nMeanings:\nVerb.',
        'Word: run\n\n[English] · //\n\nMeanings:\nVerb.',
        'Word: run\n\nChinese (Mandarin) · //\n\nMeanings:\nVerb.',
        'Word: run\n\nChinese (Mandarin) · /IPA/\n\nMeanings:\nVerb.',
        'Word: run\n\n<language> · /yuánshēng/\n\nMeanings:\nVerb.',
        'Word: run\n\n' + 'a'.repeat(81) + ' · /rʌn/\n\nMeanings:\nVerb.',
        'Word: run\n\nEnglish] · /rʌn/\n\nMeanings:\nVerb.',
        'Word: run\n\n[English · /rʌn/\n\nMeanings:\nVerb.',
        'Word: run\n\n[English] · /IPA/\n\nMeanings:\nVerb.',
        'Word: run\n\n[English] · /?/\n\nMeanings:\nVerb.',
        'Word: run\n\n[English] · /' + 'ə'.repeat(121) + '/\n\nMeanings:\nVerb.',
        makeDictionary().replace('Meanings:', '**Meanings:**'),
        makeDictionary({ context: true }).replace('Meaning in context:', 'Original form: bank\n\nMeaning in context:'),
        'Word: run\n\nMeanings:',
        'Word: run\n\nMeaning in context:\nWord: nested is reserved.',
        'Word: run\n\nMeanings:\nA\uD800 broken value.',
        'Word: run\n\nMeanings:\nBad\u0000char.',
        'Word: run\n\n' + 'a\n'.repeat(1_000),
        'a'.repeat(60_001),
    ])('rejects fundamentally invalid document %#', raw => {
        expect(parseDictionaryDocument(raw, true)).toBeUndefined()
    })
})
