import { isReservedDictionaryLine, parseDictionaryDocument, readBoundedLines, type InlineSpeechAnchor, type InlineSpeechKind } from './parse-dictionary-document'

export type { InlineSpeechAnchor, InlineSpeechKind }
export type InlineSpeechProfile = 'word' | 'context' | 'examples'

export interface InlineSpeechDocument {
    profile: InlineSpeechProfile
    languageRole: 'source' | 'target'
    anchors: readonly InlineSpeechAnchor[]
}

interface Line { text: string; start: number; end: number; number: number }

const separated = (before: Line, after: Line): boolean => after.number > before.number + 1

/** Markdown-safe plainness check for the `examples` profile rendered through `MarkdownView`. */
function plain(text: string): boolean {
    return !/[`*_\\<>|$]/.test(text) && !text.includes('~~')
        && !/&(?:#(?:x[\da-f]+|\d+)|[a-z][\da-z]+);/i.test(text)
        && !/!?\[[^\]]*\](?:\(|\[)|^\s*\[[^\]]+\]:|(?:https?:\/\/|www\.)|\b[\w.+-]+@[\w-]+\./i.test(text)
        && !/^\s*(?:#{1,6}\s|[-+]\s|\d+[.)]\s|[-=]{2,}\s*$)/.test(text)
        && !/^ {4}/.test(text) && !/ {2}$/.test(text)
}

function value(text: string, limit: number): boolean {
    return text.length > 0 && text.trim() === text && Array.from(text).length <= limit && plain(text)
}

function parseExamplesOnlyDocument(raw: string): InlineSpeechDocument | undefined {
    const lines = readBoundedLines(raw, true)
    const first = lines?.[0]
    if (!lines || first?.text !== 'Examples:') return undefined
    const anchors: InlineSpeechAnchor[] = []
    let previous: Line = first
    let cursor = 1
    let ordinal = 0
    while (cursor < lines.length) {
        const line = lines[cursor]
        if (!line) break
        cursor += 1
        const match = /^(\d{1,2})\. (.+)$/.exec(line.text)
        const number = match?.[1]
        const sentence = match?.[2]
        if (!number || !sentence || number !== String(++ordinal) || ordinal > 10 || !separated(previous, line) || !value(sentence, 500) || isReservedDictionaryLine(sentence)) {
            return undefined
        }
        anchors.push({ id: `example:${ordinal}:${line.end}`, kind: 'example', text: sentence, start: line.start + number.length + 2, end: line.end, insertOffset: line.end, ordinal })
        previous = line
    }
    if (!ordinal) return undefined
    return { profile: 'examples', languageRole: 'target', anchors }
}

/** Bounded, complete-document recognition; all offsets refer to the untouched UTF-16 input. */
export function parseInlineSpeechDocument(raw: string): InlineSpeechDocument | undefined {
    const first = raw.split(/\r\n|\r|\n/).find(line => line.trim())
    if (first && /^Word(?::|：)/.test(first)) {
        const doc = parseDictionaryDocument(raw, true)
        if (!doc?.profile || doc.anchors.length === 0) return undefined
        return { profile: doc.profile, languageRole: 'source', anchors: doc.anchors }
    }
    return parseExamplesOnlyDocument(raw)
}
