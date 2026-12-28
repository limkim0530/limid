/**
 * Vocabulary terms: a word, phrase or idiom on a single line. Pure string rules
 * shared by the UIs (to decide whether to show "Save word") and by the worker
 * (which validates again before writing).
 *
 * The limit is duplicated in contracts; a test keeps the two equal so the
 * Quick UI can import this leaf module without the contract schemas.
 */
export const MAX_VOCABULARY_TERM_CODE_POINTS = 100

const LINE_BREAK = /[\r\n]/

function countCodePoints(text: string): number {
    let count = 0
    for (const _ of text) count += 1
    return count
}

/** Trim, collapse internal whitespace to one space and apply Unicode NFC. */
export function normalizeTerm(text: string): string {
    return text.normalize('NFC').replace(/\s+/g, ' ').trim()
}

/** True when the (trimmed) text has no line breaks and the normalised term fits the limit. */
export function isCollectableTerm(text: string): boolean {
    const trimmed = text.trim()
    if (trimmed.length === 0 || LINE_BREAK.test(trimmed)) return false
    return countCodePoints(normalizeTerm(trimmed)) <= MAX_VOCABULARY_TERM_CODE_POINTS
}
