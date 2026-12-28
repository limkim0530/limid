import { termSourceLanguage } from '@limid/core/language-script'
import type { TranslationViewState } from '../translation/use-translation'

/** A result's word is saved in the language shown with it; a word picked from a text in another script is not in that language. */
export function collectSourceLanguage({ input, language }: Pick<TranslationViewState, 'input' | 'language'>, fallback = 'auto'): string {
    const shown = language?.sourceLanguage ?? input?.sourceLanguage ?? fallback
    const lookup = input?.contextualLookup
    return lookup ? termSourceLanguage(input.text.slice(lookup.start, lookup.end), shown) : shown
}
