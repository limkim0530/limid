import { describe, expect, it } from 'vitest'
import { parseInlineSpeechDocument } from './parse-inline-speech'

function dictionary({ word = 'run', ipa = 'rʌn', sentences = ['I run (with friends).', 'Run again.', 'Run again.'], translations = true, context = false } = {}): string {
    return [
        `Word: ${word}`, '', ...(ipa ? [`[English] · /${ipa}/`, ''] : []),
        ...(context ? ['Meaning in context:', 'Move quickly.', '', 'Sentence meaning:', 'The runner moves.', '', 'Idioms and collocations:', 'None apply.', ''] : ['Original form: run', '', 'Meanings:', '[verb] Move quickly.', '']),
        ...(context ? [] : ['Etymology:', 'Old English.', '']),
        'Examples:', '',
        ...sentences.flatMap((sentence, index) => [`${index + 1}. ${sentence}`, '', ...(translations ? [`    Translation: 译文 ${index + 1}。`, ''] : [])]),
    ].join('\n')
}

const examples = (sentences: string[]) => `Examples:\n\n${sentences.map((sentence, index) => `${index + 1}. ${sentence}`).join('\n\n')}`

describe('complete inline speech documents', () => {
    it.each(['\n', '\r\n', '\r'])('keeps raw offsets, parentheses, duplicate identities and Unicode with %j', (newline) => {
        const raw = ('\n' + dictionary({ word: '𠮷run', sentences: ['I run (with friends) “today”.', '重复𠮷句。', '重复𠮷句。'] }) + '\n').replaceAll('\n', newline)
        const document = parseInlineSpeechDocument(raw)!
        expect(document).toMatchObject({ profile: 'word', languageRole: 'source' })
        expect(document.anchors.map(anchor => anchor.text)).toEqual(['𠮷run', 'I run (with friends) “today”.', '重复𠮷句。', '重复𠮷句。'])
        expect(new Set(document.anchors.map(anchor => anchor.id)).size).toBe(4)
        for (const anchor of document.anchors) {
            expect(raw.slice(anchor.start, anchor.end)).toBe(anchor.text)
            expect(raw.slice(anchor.insertOffset, anchor.insertOffset + newline.length)).toBe(newline)
        }
        expect(document.anchors[0]!.insertOffset).toBe(raw.indexOf('/rʌn/') + '/rʌn/'.length)
        expect(document.anchors[0]!.end).toBeLessThan(document.anchors[0]!.insertOffset)
    })

    it.each([true, false])('recognizes contextual and ordinary profiles with translations=%s', (translations) => {
        for (const context of [true, false]) {
            const raw = dictionary({ context, translations })
            expect(parseInlineSpeechDocument(raw)).toMatchObject({ profile: context ? 'context' : 'word', languageRole: 'source' })
        }
    })

    it('allows omitted phonetics and one to ten complete examples, without inventing a word button', () => {
        const document = parseInlineSpeechDocument(dictionary({ ipa: '', sentences: ['Run.'] }))!
        expect(document.anchors).toHaveLength(1)
        expect(document.anchors[0]).toMatchObject({ kind: 'example', ordinal: 1, text: 'Run.' })
        const ten = Array.from({ length: 10 }, (_, index) => `Sentence ${index + 1}.`)
        expect(parseInlineSpeechDocument(dictionary({ sentences: ten }))?.anchors).toHaveLength(11)
        const projected = parseInlineSpeechDocument(examples(ten))
        expect(projected).toMatchObject({ profile: 'examples', languageRole: 'target' })
        expect(projected?.anchors.at(-1)).toMatchObject({ ordinal: 10, text: 'Sentence 10.' })
        expect(parseInlineSpeechDocument(examples([...ten, 'Eleven.']))).toBeUndefined()
    })

    it('recognizes bracketless phonetic lines and keeps word and example speech anchors', () => {
        const raw = dictionary({ word: '原生', ipa: 'yuánshēng', sentences: ['这种植物原生于热带地区。'] })
            .replace('[English] · /yuánshēng/', 'Chinese (Mandarin) · /yuánshēng/')
        const document = parseInlineSpeechDocument(raw)!
        expect(document).toMatchObject({ profile: 'word', languageRole: 'source' })
        expect(document.anchors.map(anchor => ({ kind: anchor.kind, text: anchor.text }))).toEqual([
            { kind: 'word', text: '原生' },
            { kind: 'example', text: '这种植物原生于热带地区。' },
        ])
    })

    it('keeps valid word and example anchors when dictionary bodies contain technical characters or partial degradation', () => {
        const tech = dictionary({
            word: 'single_entry',
            sentences: ['Run `codex-x86_64-unknown-linux-musl` from $HOME.', 'Visit https://example.com/a_b.', 'Broken 4th omitted'],
            context: true,
        }).replace('3. Broken 4th omitted', '4. Skipped ordinal.')
        const document = parseInlineSpeechDocument(tech)!
        expect(document).toMatchObject({ profile: 'context', languageRole: 'source' })
        expect(document.anchors.map(anchor => anchor.text)).toEqual([
            'single_entry',
            'Run `codex-x86_64-unknown-linux-musl` from $HOME.',
            'Visit https://example.com/a_b.',
        ])
    })

    it.each([
        ['word', 100, (n: number) => dictionary({ word: '𠮷'.repeat(n) })],
        ['IPA', 120, (n: number) => dictionary({ ipa: 'ə'.repeat(n) })],
        ['sentence', 500, (n: number) => examples(['𠮷'.repeat(n)])],
        ['translation', 500, (n: number) => dictionary({ sentences: ['Run.'] }).replace('译文 1。', '𠮷'.repeat(n))],
    ] as const)('checks %s code points without cutting surrogate pairs', (kind, limit, make) => {
        expect(parseInlineSpeechDocument(make(limit))).toBeDefined()
        if (kind === 'word' || kind === 'IPA' || kind === 'sentence') {
            expect(parseInlineSpeechDocument(make(limit + 1))).toBeUndefined()
        } else {
            // Exceeding translation length on example 1 degrades the example translation while keeping the valid word anchor.
            const doc = parseInlineSpeechDocument(make(limit + 1))!
            expect(doc.anchors.map(a => a.kind)).toEqual(['word', 'example'])
        }
    })

    it('checks the global text and logical-line budgets before producing any partial anchors', () => {
        const base = dictionary()
        const atLimit = base.replace('Old English.', 'a'.repeat(60_000 - base.length + 'Old English.'.length))
        expect(atLimit).toHaveLength(60_000)
        expect(parseInlineSpeechDocument(atLimit)).toBeDefined()
        expect(parseInlineSpeechDocument(atLimit + 'a')).toBeUndefined()
        const lines = base.split('\n').length
        const thousand = '\n'.repeat(1_000 - lines) + base
        expect(parseInlineSpeechDocument(thousand)).toBeDefined()
        expect(parseInlineSpeechDocument('\n' + thousand)).toBeUndefined()
    })
})

describe('fail open for invalid structures, never guess or repair raw text', () => {
    it.each([
        ['old template', 'run (original form)\n[English] · /rʌn/\n\nExamples:\n1. Run. (跑。)'],
        ['stray IPA', '/rʌn/'], ['empty', ''], ['unknown', 'Some prose.'],
        ['empty word', dictionary({ word: '' })], ['placeholder word', dictionary({ word: '<word>' })],
        ['whitespace word', dictionary({ word: ' run' })], ['empty IPA', dictionary().replace('/rʌn/', '//')],
        ['placeholder IPA', dictionary({ ipa: 'IPA' })], ['punctuation IPA', dictionary({ ipa: '?' })],
        ['context with Original form', dictionary({ context: true }).replace('Meaning in context:', 'Original form: run\n\nMeaning in context:')],
        ['empty sentence', examples([''])],
        ['trailing other section in examples-only', examples(['Run.']) + '\n\nEtymology:\nUnknown.'],
        ['tag case', dictionary().replace('Word:', 'word:')],
        ['empty body', dictionary().replace('[verb] Move quickly.', '')],
        ['three spaces in examples-only', examples(['Run.']) + '\n\n   Translation: 跑。'],
        ['translated Examples-only', 'Examples:\n\n1. Run.\n\n    Translation: 跑。'],
    ])('rejects %s without an exception or partial result', (_name, raw) => {
        expect(parseInlineSpeechDocument(raw)).toBeUndefined()
    })

    it.each(['**bold**', '_italic_', '~~deleted~~', '`code`', '[link](https://example.com)', '![image](https://example.com)', '<script>x</script>', '&amp;', '$x$', '\\escaped', '> quote', '| table |', '- nested list', '    code', '# heading', '[ref]: https://example.com', 'https://example.com', 'user@example.com', '\u0000', '\u0009', '\u2028', '\u2029', '\ud800', '\udfff'])('rejects unsafe Markdown or control text %j in examples-only documents', (bad) => {
        expect(parseInlineSpeechDocument(examples([bad])), bad).toBeUndefined()
    })

    it.each(['\u0000', '\u0009', '\u2028', '\u2029', '\ud800', '\udfff'])('rejects control or lone surrogate %j anywhere in dictionary documents', (bad) => {
        for (const raw of [dictionary({ word: bad }), dictionary({ ipa: bad }), dictionary().replace('[verb] Move quickly.', bad), dictionary().replace('Old English.', bad)]) {
            expect(parseInlineSpeechDocument(raw), raw).toBeUndefined()
        }
    })
})
