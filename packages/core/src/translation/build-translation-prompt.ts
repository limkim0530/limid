import { languageDisplayName } from '../language/language-names'
import type { ChatMessage, TranslationInput } from './types'

export const TRANSLATION_SYSTEM_PROMPT =
    'You are a professional translation engine. Return only the translation, with no explanations, notes or quotation marks around it. Preserve explicit line breaks, blank lines, and paragraph and list boundaries in the input. Translate each item in its original order; do not merge separate items into one paragraph.'

/**
 * Pure prompt builder for the standard translate action.
 *
 * The user text is always placed as the final segment of the user message and
 * never interpolated into instructions, so text that looks like an instruction
 * is still just text to translate.
 */
export function buildTranslationPrompt(input: TranslationInput): ChatMessage[] {
    const target = languageDisplayName(input.targetLanguage)
    const instruction =
        input.sourceLanguage === 'auto'
            ? `Detect the language of the following text and translate it into ${target}. Keep this target language even when the text is already in it.`
            : `Translate the following text from ${languageDisplayName(input.sourceLanguage)} to ${target}.`

    return [
        { role: 'system', content: TRANSLATION_SYSTEM_PROMPT },
        { role: 'user', content: `${instruction}\n\n${input.text}` },
    ]
}
