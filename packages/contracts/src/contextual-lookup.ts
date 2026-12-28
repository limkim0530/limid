import * as z from 'zod/mini'
import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, MAX_TRANSLATION_TEXT_LENGTH } from './translation-limits'

export const MAX_CONTEXTUAL_TERM_CODE_POINTS = 100

/** Offsets into the unchanged original text, measured in UTF-16 units. */
export const contextualLookupRangeSchema = z.object({
    start: z.int().check(z.minimum(0), z.maximum(MAX_TRANSLATION_TEXT_LENGTH)),
    end: z.int().check(z.minimum(1), z.maximum(MAX_TRANSLATION_TEXT_LENGTH)),
}).check(z.refine((range) => range.start < range.end, 'Selection must not be empty'))

export type ContextualLookupRange = z.infer<typeof contextualLookupRangeSchema>

function splitsSurrogatePair(text: string, offset: number): boolean {
    const before = text.charCodeAt(offset - 1)
    const after = text.charCodeAt(offset)
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

function hasValidBounds(text: string, start: number, end: number): boolean {
    return text.length <= MAX_TRANSLATION_TEXT_LENGTH
        && Number.isInteger(start) && Number.isInteger(end)
        && start >= 0 && start < end && end <= text.length
        && !splitsSurrogatePair(text, start) && !splitsSurrogatePair(text, end)
        && countCodePoints(text) <= MAX_TRANSLATION_TEXT_CODE_POINTS
}

/** Validates a canonical range; runtime boundaries never trim or repair it. */
export function isValidContextualLookup(text: string, range: ContextualLookupRange): boolean {
    if (!hasValidBounds(text, range.start, range.end)) return false
    const term = text.slice(range.start, range.end)
    return term.length > 0 && term === term.trim() && term !== text.trim()
        && countCodePoints(term) <= MAX_CONTEXTUAL_TERM_CODE_POINTS
        && /[\p{L}\p{N}]/u.test(term) && !/[\r\n\u2028\u2029]/u.test(term)
}

/** Only the input UI normalizes an explicit selection, preserving the full text. */
export function normalizeContextualLookupRange(text: string, start: number, end: number): ContextualLookupRange | undefined {
    if (!hasValidBounds(text, start, end)) return undefined
    const selected = text.slice(start, end)
    const term = selected.trim()
    const canonicalStart = start + selected.length - selected.trimStart().length
    const range = { start: canonicalStart, end: canonicalStart + term.length }
    return isValidContextualLookup(text, range) ? range : undefined
}

export function sameContextualLookup(left: ContextualLookupRange | undefined, right: ContextualLookupRange | undefined): boolean {
    return left === undefined ? right === undefined : left.start === right?.start && left.end === right?.end
}
