import { isSingleWord } from '../dictionary/is-single-word'

/** Mirrors the leaf contract without importing its runtime schemas into page code. */
export const MAX_WORD_LOOKUP_CODE_POINTS = 100
export function isWordLookupTerm(term: string): boolean {
    return !!term && Array.from(term).length <= MAX_WORD_LOOKUP_CODE_POINTS
        && /\p{L}/u.test(term) && !/[\s\p{C}]/u.test(term) && isSingleWord(term)
}

export interface WordSegment { term: string; start: number; end: number }

export function findWordSegment(text: string, offset: number): WordSegment | undefined {
    if (!Number.isInteger(offset) || offset < 0 || offset >= text.length) return undefined
    const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter
    if (typeof Segmenter !== 'function') return undefined
    for (const part of new Segmenter(undefined, { granularity: 'word' }).segment(text)) {
        const end = part.index + part.segment.length
        if (offset >= part.index && offset < end) {
            return part.isWordLike && isWordLookupTerm(part.segment) ? { term: part.segment, start: part.index, end } : undefined
        }
    }
    return undefined
}
