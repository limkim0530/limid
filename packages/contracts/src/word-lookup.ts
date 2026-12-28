import * as z from 'zod/mini'

export const MAX_WORD_LOOKUP_CODE_POINTS = 100
export const WORD_LOOKUP_MODES = ['preview', 'details'] as const
export type WordLookupMode = (typeof WORD_LOOKUP_MODES)[number]
export const wordLookupModeSchema = z.enum(WORD_LOOKUP_MODES)

/** Current canonical words only; no trimming, repair, or early format defaults. */
export function isWordLookupTerm(term: string): boolean {
    if (!term || Array.from(term).length > MAX_WORD_LOOKUP_CODE_POINTS || !/\p{L}/u.test(term) || /[\s\p{C}]/u.test(term)) return false
    const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter
    if (typeof Segmenter !== 'function') return false
    let count = 0
    for (const part of new Segmenter(undefined, { granularity: 'word' }).segment(term)) {
        if (!part.isWordLike || ++count > 1) return false
    }
    return count === 1
}

interface WordLookupInput {
    text: string
    actionId?: string | undefined
    providerId?: string | undefined
    modelId?: string | undefined
    contextualLookup?: unknown
    wordLookup?: WordLookupMode | undefined
    settingsRevision?: number | undefined
}

/** Shared dependencies for messages and persistent details; preview never persists. */
export function isValidWordLookup(input: WordLookupInput): boolean {
    if (input.wordLookup === undefined) return input.settingsRevision === undefined
    return input.actionId === 'translate' && !!input.providerId && !!input.modelId
        && input.contextualLookup === undefined && isWordLookupTerm(input.text)
        && (input.wordLookup === 'preview'
            ? typeof input.settingsRevision === 'number' && Number.isSafeInteger(input.settingsRevision) && input.settingsRevision >= 0
            : input.settingsRevision === undefined)
}
