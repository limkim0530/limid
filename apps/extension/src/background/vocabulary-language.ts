import type { AutoTargets, VocabularyMatches } from '@limid/contracts'
import { assumePreferredSource } from '@limid/core/language'
import { createVocabularyMatcher, type VocabularyMatcher, type VocabularyWord } from '@limid/core/vocabulary-match'

/**
 * The only place that settles a vocabulary entry's `auto` language. Collecting, looking up, counting and importing
 * share it, so a word saved from an automatic result and from an explicit one is the same entry.
 */
export function vocabularySourceLanguage(term: string, sourceLanguage: string, pair: AutoTargets): string {
    return sourceLanguage === 'auto' ? assumePreferredSource(term, pair) ?? 'auto' : sourceLanguage
}

/** Marks saved words in page texts. The matcher is rebuilt only for another word list or language pair. */
export function createVocabularyMatching(words: () => Promise<readonly VocabularyWord[]>) {
    let current: { words: readonly VocabularyWord[]; first: string; second: string; match: VocabularyMatcher } | undefined
    return async (texts: readonly { text: string; language: string }[], pair: AutoTargets): Promise<VocabularyMatches> => {
        const list = await words()
        if (current?.words !== list || current.first !== pair.first || current.second !== pair.second) {
            current = { words: list, first: pair.first, second: pair.second, match: createVocabularyMatcher(list, pair) }
        }
        const { match } = current
        return { matches: texts.map(({ text, language }) => match(text, language)) }
    }
}
