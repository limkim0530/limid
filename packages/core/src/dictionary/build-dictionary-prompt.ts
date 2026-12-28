import { languageDisplayName } from '../language/language-names'
import type { ChatMessage, TranslationInput } from '../translation/types'
import { dictionaryOutputFormat } from './output-format'

/**
 * Dictionary-style prompt for a single word.
 *
 * One system message with the task and the output format, one user message with
 * the word. The word is only ever placed in the user message.
 */
export function buildDictionaryPrompt(input: TranslationInput): ChatMessage[] {
    const target = languageDisplayName(input.targetLanguage)
    const source = input.sourceLanguage === 'auto' ? undefined : languageDisplayName(input.sourceLanguage)
    const sameLanguage = source !== undefined && source === target
    const system = [
        `You write dictionary entries for language learners. The user sends one word${source === undefined ? '' : ` in ${source}`}; reply with its entry, explained in ${target}.`,
        `Cover its base form when that differs, its language, its pronunciation, every sense with the part of speech, 3 or more example sentences${sameLanguage ? '' : ` translated into ${target}`}, and where the word comes from.`,
        'When the word looks misspelled, write the entry for the word that was most likely meant.',
        ...dictionaryOutputFormat(target, sameLanguage, false, input.sourceLanguage === 'auto'),
    ].join('\n')
    return [
        { role: 'system', content: system },
        { role: 'user', content: `Look up this word: ${input.text.trim()}` },
    ]
}
