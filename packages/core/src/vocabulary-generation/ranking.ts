import type { VocabularyGenerationWord } from '@limid/contracts'
import { MAX_VOCABULARY_GENERATION_WORDS } from '@limid/contracts/vocabulary-generation-limits'

export interface VocabularyGenerationCandidate extends VocabularyGenerationWord { updatedAt: number }

export function compareVocabularyGenerationWords(a: VocabularyGenerationCandidate, b: VocabularyGenerationCandidate): number {
    return b.reviewCount - a.reviewCount || b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/**
 * Keep only ten small independent candidates; never retain stored explanations. A spelling saved in several
 * languages is offered once, by its best entry, because the writing input is one distinct term per line.
 */
export function addVocabularyGenerationWord(top: VocabularyGenerationCandidate[], item: VocabularyGenerationCandidate): void {
    const spelling = item.term.toLowerCase()
    const same = top.findIndex((previous) => previous.term.toLowerCase() === spelling)
    const kept = top[same]
    if (kept) {
        if (compareVocabularyGenerationWords(item, kept) > 0) return
        top.splice(same, 1)
    }
    const index = top.findIndex((previous) => compareVocabularyGenerationWords(item, previous) < 0)
    const slot = index < 0 ? top.length : index
    if (slot >= MAX_VOCABULARY_GENERATION_WORDS) return
    top.splice(slot, 0, { id: item.id, term: item.term, sourceLanguage: item.sourceLanguage, reviewCount: item.reviewCount, updatedAt: item.updatedAt })
    if (top.length > MAX_VOCABULARY_GENERATION_WORDS) top.pop()
}
