import type { PageContextData, PageContextFailure } from './page-context-api'
import { isPageContextTerm } from './selection-snapshot'

function splitsPair(text: string, offset: number): boolean {
    const a = text.charCodeAt(offset - 1), b = text.charCodeAt(offset)
    return a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff
}

/** Map the actual emitted fragments, including CRLF spanning adjacent text nodes. */
export function normalizePageContextText(fragments: readonly string[], start: number, end: number, term: string): PageContextData | PageContextFailure {
    const raw = fragments.join('')
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > raw.length
        || splitsPair(raw, start) || splitsPair(raw, end)) return 'unavailable'
    let text = '', mappedStart = -1, mappedEnd = -1
    for (let index = 0; index < raw.length;) {
        if (index === start) mappedStart = text.length
        if (index === end) mappedEnd = text.length
        const pair = raw[index] === '\r' && raw[index + 1] === '\n'
        text += raw[index] === '\r' ? '\n' : raw[index] === '\u00a0' ? ' ' : raw.charAt(index)
        index += pair ? 2 : 1
        if (pair && index - 1 === start) mappedStart = text.length
        if (pair && index - 1 === end) mappedEnd = text.length
    }
    if (end === raw.length) mappedEnd = text.length
    if (mappedStart < 0 || mappedEnd < 0) return 'unavailable'
    const selected = text.slice(mappedStart, mappedEnd), actual = selected.trim()
    const offset = text.length - text.trimStart().length
    const canonicalStart = mappedStart + selected.length - selected.trimStart().length - offset
    text = text.trim()
    if (actual !== term || !isPageContextTerm(actual)) return 'unavailable'
    if (text.length > 4000 || Array.from(text).length > 2000) return 'too-large'
    if (text === actual) return 'no-context'
    const range = { start: canonicalStart, end: canonicalStart + actual.length }
    return text.slice(range.start, range.end) === term ? { text, contextualLookup: range } : 'unavailable'
}
