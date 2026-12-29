export type InlineSpeechKind = 'word' | 'example'

export interface InlineSpeechAnchor {
    id: string
    kind: InlineSpeechKind
    text: string
    start: number
    end: number
    insertOffset: number
    ordinal?: number
}

export interface DictionarySpan {
    start: number
    end: number
    text: string
}

export type DictionaryProfile = 'word' | 'context'
export type DictionarySectionKind = 'meanings' | 'meaningInContext' | 'sentenceMeaning' | 'idioms'

export interface DictionaryExample {
    ordinal: number
    sentence: DictionarySpan
    translation?: DictionarySpan
    anchorId?: string
}

export interface DictionaryDocument {
    complete: boolean
    profile?: DictionaryProfile
    headword?: DictionarySpan
    phonetic?: DictionarySpan
    originalForm?: DictionarySpan
    sections: { kind: DictionarySectionKind; text?: DictionarySpan }[]
    examples: DictionaryExample[]
    etymology?: DictionarySpan
    tail?: DictionarySpan
    wordAnchorId?: string
    anchors: readonly InlineSpeechAnchor[]
}

interface Line {
    text: string
    start: number
    end: number
    number: number
    closed: boolean
}

const CONTEXT_SECTIONS: readonly { kind: Exclude<DictionarySectionKind, 'meanings'>; prefix: string; labels: readonly string[] }[] = [
    { kind: 'meaningInContext', prefix: 'Meaning in context', labels: ['Meaning in context:', 'Meaning in context：'] },
    { kind: 'sentenceMeaning', prefix: 'Sentence meaning', labels: ['Sentence meaning:', 'Sentence meaning：'] },
    { kind: 'idioms', prefix: 'Idioms and collocations', labels: ['Idioms and collocations:', 'Idioms and collocations：'] },
]

const PLACEHOLDER_VALUE = /^<(?:word|headword|sentence|language|phonetic notation|original form[^<>]*|meaning[^<>]*|idiom[^<>]*|sentence translation[^<>]*|etymology[^<>]*)>$/i
const RESERVED_LINE = /^(?:Word(?::|：)|Original form(?::|：)|(?:Meanings|Meaning in context|Sentence meaning|Idioms and collocations|Examples|Etymology)(?::|：)|[ ]{0,8}Translation(?::|：))|^\[[^[\]]+\]\s*[·•]\s*\//

export function isReservedDictionaryLine(text: string): boolean {
    return RESERVED_LINE.test(text)
}

function trimmedSpan(raw: string, start: number, end: number): DictionarySpan | undefined {
    while (start < end && /\s/.test(raw.charAt(start))) start += 1
    while (end > start && /\s/.test(raw.charAt(end - 1))) end -= 1
    if (start >= end) return undefined
    return { start, end, text: raw.slice(start, end) }
}

const BRACKETED_PHONETIC = /^\[([^[\]]+)\]\s*[·•]\s*\/([^/]+)\/[ ]*$/
/** The bounded length keeps a long whitespace run from backtracking quadratically. */
const BRACKETLESS_PHONETIC = /^([^[\]:：/·•*`<>\\\r\n]{1,80}?)\s*[·•]\s*\/([^/]+)\/[ ]*$/
const PENDING_BRACKETLESS_PHONETIC = /^[^[\]:：/·•*`<>\\\r\n]{1,80}(?:\s*[·•]\s*(?:\/[^/\r\n]{0,120})?)?$/

function parsePhoneticLine(text: string): { language: string; ipa: string } | undefined {
    const match = text.startsWith('[') ? BRACKETED_PHONETIC.exec(text) : BRACKETLESS_PHONETIC.exec(text)
    if (!match) return undefined
    const language = match[1]?.trim() ?? ''
    const ipa = match[2]?.trim() ?? ''
    if (!language || Array.from(language).length > 80 || !/[\p{L}]/u.test(language)
        || /^(?:N\/A|none|unknown|undefined)$/i.test(language) || PLACEHOLDER_VALUE.test(language)) {
        return undefined
    }
    if (!ipa || Array.from(ipa).length > 120 || !/[\p{L}\p{N}]/u.test(ipa)
        || /^(?:IPA|N\/A|none|unknown|undefined)$/i.test(ipa) || PLACEHOLDER_VALUE.test(ipa)) {
        return undefined
    }
    return { language, ipa }
}

function isPendingPhoneticLine(text: string): boolean {
    if (text.startsWith('[')) return true
    return PENDING_BRACKETLESS_PHONETIC.test(text)
}

function isPendingLabel(line: Line, labels: readonly string[]): boolean {
    return !line.closed && labels.some(label => label !== line.text && label.startsWith(line.text))
}

function isPendingTranslation(line: Line): boolean {
    if (line.closed) return false
    const stripped = line.text.replace(/^[ ]{0,8}/, '')
    return stripped.length > 0 && ['Translation: ', 'Translation：'].some(label => label !== stripped && label.startsWith(stripped))
}

function matchHeaderPrefix(text: string, prefix: string): number | undefined {
    if (!text.startsWith(prefix)) return undefined
    const colon = text.charAt(prefix.length)
    if (colon !== ':' && colon !== '：') return undefined
    return prefix.length + 1
}

function matchPrefixedLine(pattern: RegExp, text: string): { prefixLength: number; value: string } | undefined {
    const match = pattern.exec(text)
    const prefix = match?.[1]
    const value = match?.[2]
    if (prefix === undefined || value === undefined) return undefined
    return { prefixLength: prefix.length, value }
}

/** Bounded UTF-16 line reader; rejects control characters and invalid surrogates. */
export function readBoundedLines(raw: string, complete: boolean): Line[] | undefined {
    if (!raw || raw.length > 60_000) return undefined
    let count = 1
    for (let index = 0; index < raw.length; index += 1) {
        const code = raw.charCodeAt(index)
        if ((code < 32 && code !== 10 && code !== 13) || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029) return undefined
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = raw.charCodeAt(index + 1)
            if (next >= 0xdc00 && next <= 0xdfff) index += 1
            else if (complete || index !== raw.length - 1) return undefined
        } else if (code >= 0xdc00 && code <= 0xdfff) return undefined
        else if (code === 13 || code === 10) {
            if (code === 13 && raw.charCodeAt(index + 1) === 10) index += 1
            if (++count > 1_000) return undefined
        }
    }
    const lines: Line[] = []
    let start = 0
    let number = 0
    for (const match of raw.matchAll(/\r\n|\r|\n|$/g)) {
        const end = match.index
        const text = raw.slice(start, end)
        if (text.trim()) lines.push({ text, start, end, number, closed: !!match[0] || complete })
        number += 1
        start = end + match[0].length
    }
    return lines
}

/**
 * Parses `word` and `context` dictionary outputs rendered via escaped React text nodes.
 * Tolerates common LLM formatting drift and degrades trailing anomalies into `tail`
 * without dropping or duplicating any UTF-16 character.
 */
export function parseDictionaryDocument(raw: string, complete: boolean): DictionaryDocument | undefined {
    const lines = readBoundedLines(raw, complete)
    const first = lines?.[0]
    if (!lines || !first) return undefined

    const doc: DictionaryDocument = { complete, sections: [], examples: [], anchors: [] }
    const setTail = (start: number, trim = false): void => {
        doc.tail = trim ? (trimmedSpan(raw, start, raw.length) ?? { start, end: raw.length, text: raw.slice(start) }) : { start, end: raw.length, text: raw.slice(start) }
    }

    if (isPendingLabel(first, ['Word: ', 'Word：'])) {
        setTail(first.start)
        return doc
    }
    const wordMatch = matchPrefixedLine(/^(Word(?:: |： ?))(.*)$/, first.text)
    if (!wordMatch || Array.from(wordMatch.value).length > 100) return undefined
    if (!wordMatch.value) {
        if (!first.closed) { setTail(first.start); return doc }
        return undefined
    }
    if (/^\s/.test(wordMatch.value)) return undefined
    const headword = trimmedSpan(raw, first.start + wordMatch.prefixLength, first.end)
    if (!headword) return undefined
    if (first.closed && (!/[\p{L}\p{N}]/u.test(headword.text) || /^(?:N\/A|undefined|none|null)$/i.test(headword.text) || PLACEHOLDER_VALUE.test(headword.text))) {
        return undefined
    }
    doc.headword = headword

    let cursor = 1
    let next = lines[cursor]
    if (!next) return complete ? undefined : doc

    const sectionWaitLabels = [
        'Original form: ', 'Original form：',
        'Meanings:', 'Meanings：',
        'Meaning in context:', 'Meaning in context：',
        'Sentence meaning:', 'Sentence meaning：',
        'Idioms and collocations:', 'Idioms and collocations：',
    ]

    let wordAnchor: InlineSpeechAnchor | undefined
    const parsedPhonetic = parsePhoneticLine(next.text)
    if (parsedPhonetic) {
        const phonetic = trimmedSpan(raw, next.start, next.end)
        if (!phonetic) return undefined
        doc.phonetic = phonetic
        wordAnchor = { id: `word:${phonetic.end}`, kind: 'word', text: headword.text, start: headword.start, end: headword.end, insertOffset: phonetic.end }
        cursor += 1
        next = lines[cursor]
        if (!next) return complete ? undefined : doc
    } else if (next.text.startsWith('[')) {
        if (!next.closed) { setTail(next.start); return doc }
        return undefined
    }

    if (isPendingLabel(next, sectionWaitLabels)) {
        setTail(next.start)
        return doc
    }

    const originalMatch = matchPrefixedLine(/^(Original form(?:: |： ?))(.*)$/, next.text)
    if (originalMatch) {
        if (!originalMatch.value && !next.closed) { setTail(next.start); return doc }
        if (/^\s/.test(originalMatch.value)) return undefined
        const originalSpan = trimmedSpan(raw, next.start + originalMatch.prefixLength, next.end)
        if (originalSpan) {
            if (PLACEHOLDER_VALUE.test(originalSpan.text)) return undefined
            doc.originalForm = originalSpan
        }
        cursor += 1
        next = lines[cursor]
        if (!next) return complete ? undefined : doc
        if (isPendingLabel(next, ['Meanings:', 'Meanings：'])) { setTail(next.start); return doc }
    } else if (/^Original form[:：][ ]*$/.test(next.text)) {
        if (!next.closed) { setTail(next.start); return doc }
        cursor += 1
        next = lines[cursor]
        if (!next) return complete ? undefined : doc
        if (isPendingLabel(next, ['Meanings:', 'Meanings：'])) { setTail(next.start); return doc }
    }

    const meaningsPrefix = matchHeaderPrefix(next.text, 'Meanings')
    let allowedContextStart = -1
    if (meaningsPrefix !== undefined) {
        doc.profile = 'word'
    } else if (!doc.originalForm) {
        const index = CONTEXT_SECTIONS.findIndex(item => matchHeaderPrefix(next.text, item.prefix) !== undefined)
        if (index < 0) {
            if (!doc.phonetic && !next.closed && isPendingPhoneticLine(next.text)) {
                setTail(next.start)
                return doc
            }
            return undefined
        }
        doc.profile = 'context'
        allowedContextStart = index
    } else {
        return undefined
    }

    const trailingWordLabels = ['Examples:', 'Examples：', 'Etymology:', 'Etymology：']
    const exampleLabels = ['Examples:', 'Examples：']

    const collectBody = (header: Line, headerPrefixLength: number, waitLabels: readonly string[]): { span?: DictionarySpan | undefined; open: boolean } => {
        const inlineText = trimmedSpan(raw, header.start + headerPrefixLength, header.end)
        let bodyStart = inlineText?.start
        let bodyEnd = inlineText?.end
        let lastLine: Line | undefined = inlineText ? header : undefined
        while (cursor < lines.length) {
            const line = lines[cursor]
            if (!line || isReservedDictionaryLine(line.text) || (lastLine && isPendingLabel(line, waitLabels))) break
            bodyStart ??= line.start
            bodyEnd = line.end
            lastLine = line
            cursor += 1
        }
        const span = bodyStart !== undefined && bodyEnd !== undefined ? trimmedSpan(raw, bodyStart, bodyEnd) : undefined
        return { span, open: cursor === lines.length }
    }

    if (doc.profile === 'word') {
        const header = lines[cursor]
        if (!header || meaningsPrefix === undefined) return undefined
        cursor += 1
        const { span, open } = collectBody(header, meaningsPrefix, trailingWordLabels)
        if (span) doc.sections.push({ kind: 'meanings', text: span })
        else if (!complete && open) doc.sections.push({ kind: 'meanings' })
    } else {
        let contextIndex = allowedContextStart
        while (cursor < lines.length && contextIndex < CONTEXT_SECTIONS.length) {
            const header = lines[cursor]
            if (!header) break
            let matchedIndex = -1
            let matchedPrefixLen = 0
            for (let i = contextIndex; i < CONTEXT_SECTIONS.length; i += 1) {
                const def = CONTEXT_SECTIONS[i]
                if (!def) continue
                const len = matchHeaderPrefix(header.text, def.prefix)
                if (len !== undefined) { matchedIndex = i; matchedPrefixLen = len; break }
            }
            if (matchedIndex < 0) break
            const def = CONTEXT_SECTIONS[matchedIndex]
            if (!def) break
            const waitLabels = [
                ...CONTEXT_SECTIONS.slice(matchedIndex + 1).flatMap(item => item.labels),
                ...exampleLabels,
            ]
            cursor += 1
            const { span, open } = collectBody(header, matchedPrefixLen, waitLabels)
            if (span) doc.sections.push({ kind: def.kind, text: span })
            else if (!complete && open) doc.sections.push({ kind: def.kind })
            contextIndex = matchedIndex + 1
        }
    }

    if (complete && !doc.sections.some(section => !!section.text)) return undefined

    const finalize = (): DictionaryDocument => {
        if (complete) {
            const anchors: InlineSpeechAnchor[] = []
            if (wordAnchor) {
                anchors.push(wordAnchor)
                doc.wordAnchorId = wordAnchor.id
            }
            for (const example of doc.examples) {
                const anchor: InlineSpeechAnchor = {
                    id: `example:${example.ordinal}:${example.sentence.end}`,
                    kind: 'example',
                    text: example.sentence.text,
                    start: example.sentence.start,
                    end: example.sentence.end,
                    insertOffset: example.sentence.end,
                    ordinal: example.ordinal,
                }
                example.anchorId = anchor.id
                anchors.push(anchor)
            }
            doc.anchors = anchors
        }
        return doc
    }

    const afterSections = lines[cursor]
    if (!afterSections) return finalize()

    const afterWait = doc.profile === 'word' ? trailingWordLabels : exampleLabels
    if (isPendingLabel(afterSections, afterWait)) {
        setTail(afterSections.start)
        return finalize()
    }

    const examplesHeader = /^Examples[:：][ ]*$/
    let etymologyRead = false
    /** The word origin comes before the examples; entries saved by 0.1.0 have it after them. An empty one that ends the entry goes to the tail. */
    const readEtymology = (waitLabels: readonly string[]): boolean => {
        const header = lines[cursor]
        const prefixLength = doc.profile === 'word' && !etymologyRead && header ? matchHeaderPrefix(header.text, 'Etymology') : undefined
        if (!header || prefixLength === undefined) return true
        etymologyRead = true
        cursor += 1
        const { span } = collectBody(header, prefixLength, waitLabels)
        if (span) doc.etymology = span
        else if (complete && !examplesHeader.test(lines[cursor]?.text ?? '')) {
            setTail(header.start, true)
            return false
        }
        return true
    }
    if (!readEtymology(exampleLabels)) return finalize()

    const beforeExamples = lines[cursor]
    if (!beforeExamples) return finalize()
    if (isPendingLabel(beforeExamples, exampleLabels)) {
        setTail(beforeExamples.start)
        return finalize()
    }

    const isEtymologyOrPending = (line: Line | undefined): boolean =>
        doc.profile === 'word' && !etymologyRead && line !== undefined && (matchHeaderPrefix(line.text, 'Etymology') !== undefined || isPendingLabel(line, ['Etymology:', 'Etymology：']))

    if (examplesHeader.test(beforeExamples.text)) {
        const examplesHeaderStart = beforeExamples.start
        cursor += 1
        let degraded = false
        while (cursor < lines.length && doc.examples.length < 10) {
            const line = lines[cursor]
            if (!line || isEtymologyOrPending(line)) break
            const ordinal = doc.examples.length + 1
            if (isPendingLabel(line, [`${ordinal}. `])) {
                setTail(line.start)
                return finalize()
            }
            const match = /^(\d{1,2})\.[ ]+(.*)$/.exec(line.text)
            const number = match?.[1]
            const rawSentence = match?.[2]
            if (!number || rawSentence === undefined || number !== String(ordinal)) {
                setTail(doc.examples.length === 0 ? examplesHeaderStart : line.start, true)
                degraded = true
                break
            }
            if (!rawSentence && !line.closed) {
                setTail(line.start)
                return finalize()
            }
            if (Array.from(rawSentence).length > 500) {
                setTail(doc.examples.length === 0 ? examplesHeaderStart : line.start, true)
                degraded = true
                break
            }
            const sentenceSpan = trimmedSpan(raw, line.start + line.text.length - rawSentence.length, line.end)
            if (!sentenceSpan || isReservedDictionaryLine(sentenceSpan.text) || PLACEHOLDER_VALUE.test(sentenceSpan.text)) {
                setTail(doc.examples.length === 0 ? examplesHeaderStart : line.start, true)
                degraded = true
                break
            }
            const example: DictionaryExample = { ordinal, sentence: sentenceSpan }
            doc.examples.push(example)
            cursor += 1

            const translationLine = lines[cursor]
            if (translationLine) {
                if (isPendingTranslation(translationLine)) {
                    setTail(translationLine.start)
                    return finalize()
                }
                const trMatch = matchPrefixedLine(/^([ ]{0,8}Translation(?:: |： ?))(.*)$/, translationLine.text)
                if (trMatch) {
                    if (!trMatch.value && !translationLine.closed) {
                        setTail(translationLine.start)
                        return finalize()
                    }
                    if (Array.from(trMatch.value).length > 500) {
                        setTail(translationLine.start, true)
                        degraded = true
                        break
                    }
                    const trSpan = trimmedSpan(raw, translationLine.start + trMatch.prefixLength, translationLine.end)
                    if (!trSpan || isReservedDictionaryLine(trSpan.text) || PLACEHOLDER_VALUE.test(trSpan.text)) {
                        setTail(translationLine.start, true)
                        degraded = true
                        break
                    }
                    example.translation = trSpan
                    cursor += 1
                }
            }
        }

        const nextAfterExamples = lines[cursor]
        if (!degraded && complete && doc.examples.length === 0 && (!nextAfterExamples || (doc.profile === 'word' && matchHeaderPrefix(nextAfterExamples.text, 'Etymology') === undefined))) {
            setTail(examplesHeaderStart, true)
            return finalize()
        }
        if (degraded) return finalize()
        if (nextAfterExamples && !isEtymologyOrPending(nextAfterExamples)) {
            setTail(nextAfterExamples.start, true)
            return finalize()
        }
    }

    const maybeEtymology = lines[cursor]
    if (!maybeEtymology) return finalize()

    if (isEtymologyOrPending(maybeEtymology) && matchHeaderPrefix(maybeEtymology.text, 'Etymology') === undefined) {
        setTail(maybeEtymology.start)
        return finalize()
    }
    if (!readEtymology([])) return finalize()

    const trailing = lines[cursor]
    if (trailing) setTail(trailing.start, true)

    return finalize()
}
