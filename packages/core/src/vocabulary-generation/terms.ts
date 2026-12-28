import { MAX_VOCABULARY_GENERATION_WORDS } from '@limid/contracts/vocabulary-generation-limits'
import { isCollectableTerm, normalizeTerm } from '../vocabulary/normalize-term'

export type VocabularyGenerationAction = 'big-bang' | 'make-sentences'

export function isVocabularyGenerationAction(id: string): id is VocabularyGenerationAction {
    return id === 'big-bang' || id === 'make-sentences'
}

/** One nonempty line per term. Invalid input is rejected as a whole. */
export function parseVocabularyGenerationTerms(text: string): string[] | undefined {
    const terms: string[] = []
    const seen = new Set<string>()
    for (const line of text.split(/\r\n|[\r\n]/)) {
        const term = normalizeTerm(line)
        if (!term) continue
        const key = term.toLowerCase()
        if (!isCollectableTerm(term) || seen.has(key) || terms.length === MAX_VOCABULARY_GENERATION_WORDS) return undefined
        seen.add(key)
        terms.push(term)
    }
    return terms.length ? terms : undefined
}
