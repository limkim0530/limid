import type { AutoTargets } from '@limid/contracts'
import { primaryLanguage } from '@limid/contracts/language-code'
import { languageMatchesScript, termSourceLanguage } from '../language/language-script'
import { assumePreferredSource, detectedLanguageCode } from '../language/translation-language'
import { normalizeTerm } from '../vocabulary/normalize-term'

/** What matching needs from a saved entry; explanations never take part. */
export interface VocabularyWord {
    term: string
    sourceLanguage: string
}

/** Start and end of every saved word in the text, flat and ascending. The language is `auto` or any code a page may claim. */
export type VocabularyMatcher = (text: string, language: string) => number[]

interface IndexedTerm {
    text: string
    /** Primary codes of the entries with this spelling: English and German "gift" are two entries. */
    languages: Set<string>
}

/** Terms are grouped by their first characters, so one position is compared with a few terms and not with the whole vocabulary. */
const PREFIX_LENGTH = 3

const SPACING = /\s\s|[^\S ]/u

/** Lower case with one character per input character, because the positions must fit the original text. */
function lowerCase(text: string): string {
    const lower = text.toLowerCase()
    if (lower.length === text.length) return lower
    return Array.from(text, (character) => {
        const candidate = character.toLowerCase()
        return candidate.length === character.length ? candidate : character
    }).join('')
}

/** A line break or several spaces in the page equal the single space of a saved phrase; `offsets` lead back to the original. */
function collapseSpacing(text: string): { text: string; offsets?: number[] } {
    if (!SPACING.test(text)) return { text }
    const offsets: number[] = []
    let result = ''
    let spacing = false
    for (let index = 0; index < text.length; index += 1) {
        const character = text.charAt(index)
        const space = /\s/u.test(character)
        if (space && spacing) continue
        spacing = space
        result += space ? ' ' : character
        offsets.push(index)
    }
    return { text: result, offsets }
}

/**
 * The language of a word inside a text: the text's own language if the script fits, otherwise the assumption used when
 * saving, otherwise the only language of the pair written in this script. Undefined means "do not mark".
 */
function wordLanguage(term: string, textLanguage: string, pair: AutoTargets): string | undefined {
    const context = termSourceLanguage(term, textLanguage)
    if (context !== 'auto') return primaryLanguage(context)
    const assumed = assumePreferredSource(term, pair)
    if (assumed) return primaryLanguage(assumed)
    const [only, other] = [pair.first, pair.second].filter((language) => languageMatchesScript(term, language))
    return only !== undefined && other === undefined ? primaryLanguage(only) : undefined
}

/**
 * Finds whole saved words: same spelling in any case and the same language as the text, longest term first, never overlapping.
 * Both ends must be word boundaries, so "art" is not found in "start"; Chinese and Japanese use the browser's segmentation.
 */
export function createVocabularyMatcher(words: readonly VocabularyWord[], pair: AutoTargets): VocabularyMatcher {
    const terms = new Map<string, IndexedTerm>()
    for (const { term, sourceLanguage } of words) {
        const text = lowerCase(normalizeTerm(term))
        const language = sourceLanguage === 'auto' ? wordLanguage(text, 'auto', pair) : primaryLanguage(sourceLanguage)
        if (!text || language === undefined) continue
        const known = terms.get(text)
        if (known) known.languages.add(language)
        else terms.set(text, { text, languages: new Set([language]) })
    }
    const index = new Map<string, IndexedTerm[]>()
    for (const term of terms.values()) {
        const prefix = term.text.slice(0, PREFIX_LENGTH)
        const group = index.get(prefix)
        if (group) group.push(term)
        else index.set(prefix, [term])
    }
    for (const group of index.values()) group.sort((left, right) => right.text.length - left.text.length)
    if (index.size === 0) return () => []

    const segmenter = new Intl.Segmenter('en', { granularity: 'word' })
    return (original, claimed) => {
        const language = detectedLanguageCode(claimed) ?? 'auto'
        const collapsed = collapseSpacing(original)
        const text = lowerCase(collapsed.text)
        const starts: number[] = []
        const boundaries = new Uint8Array(text.length + 1)
        for (const segment of segmenter.segment(collapsed.text)) {
            starts.push(segment.index)
            boundaries[segment.index] = 1
        }
        boundaries[text.length] = 1

        const decided = new Map<IndexedTerm, boolean>()
        const sameLanguage = (term: IndexedTerm): boolean => {
            let same = decided.get(term)
            if (same === undefined) {
                const resolved = wordLanguage(term.text, language, pair)
                same = resolved !== undefined && term.languages.has(resolved)
                decided.set(term, same)
            }
            return same
        }
        const longestAt = (start: number): IndexedTerm | undefined => {
            // A group holds terms of one prefix length only: the full length, or a shorter term as a whole.
            for (let length = Math.min(PREFIX_LENGTH, text.length - start); length > 0; length -= 1) {
                const found = index.get(text.slice(start, start + length))
                    ?.find((term) => boundaries[start + term.text.length] === 1 && text.startsWith(term.text, start) && sameLanguage(term))
                if (found) return found
            }
            return undefined
        }

        const matches: number[] = []
        let end = 0
        for (const start of starts) {
            if (start < end) continue
            const found = longestAt(start)
            if (!found) continue
            end = start + found.text.length
            const { offsets } = collapsed
            matches.push(offsets?.[start] ?? start, offsets ? (offsets[end - 1] ?? 0) + 1 : end)
        }
        return matches
    }
}
