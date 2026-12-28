import type { ContextualLookupRange } from '@limid/contracts'

/** Mirrors the leaf contract without shipping its schemas in the injected Quick UI. */
export const QUICK_CONTEXTUAL_TERM_LIMIT = 100
const MAX_SOURCE_UNITS = 40_000
const MAX_SOURCE_POINTS = 20_000

export function sameQuickLookup(a: ContextualLookupRange | undefined, b: ContextualLookupRange | undefined): boolean {
    return a === undefined ? b === undefined : a.start === b?.start && a.end === b?.end
}

function pointsWithin(text: string, limit: number): boolean {
    let count = 0
    for (const _point of text) if (++count > limit) return false
    return true
}

export function isQuickContextTerm(term: string): boolean {
    return !!term && term === term.trim() && pointsWithin(term, QUICK_CONTEXTUAL_TERM_LIMIT)
        && /[\p{L}\p{N}]/u.test(term) && !/[\r\n\u2028\u2029]/u.test(term)
}

function splitsPair(text: string, offset: number): boolean {
    const before = text.charCodeAt(offset - 1), after = text.charCodeAt(offset)
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/** Normalize only the explicit UI selection; keep the original source unchanged. */
export function normalizeQuickLookup(text: string, start: number, end: number): ContextualLookupRange | undefined {
    if (text.length > MAX_SOURCE_UNITS || !Number.isInteger(start) || !Number.isInteger(end)
        || start < 0 || start >= end || end > text.length || splitsPair(text, start) || splitsPair(text, end)
        || !pointsWithin(text, MAX_SOURCE_POINTS)) return undefined
    const selected = text.slice(start, end), term = selected.trim()
    if (term === text.trim() || !isQuickContextTerm(term)) return undefined
    const canonicalStart = start + selected.length - selected.trimStart().length
    return { start: canonicalStart, end: canonicalStart + term.length }
}

export function validQuickLookup(text: string, range: ContextualLookupRange): boolean {
    return sameQuickLookup(range, normalizeQuickLookup(text, range.start, range.end))
}
