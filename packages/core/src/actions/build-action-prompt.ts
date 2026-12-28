import { actionSettingsSchema, type ActionSettings } from '@limid/contracts'
import { buildDictionaryPrompt } from '../dictionary/build-dictionary-prompt'
import { isWordLookupTerm } from '../word-lookup/term'
import { buildContextualDictionaryPrompt } from '../dictionary/build-contextual-dictionary-prompt'
import { isSingleWord } from '../dictionary/is-single-word'
import { languageDisplayName } from '../language/language-names'
import { buildTranslationPrompt } from '../translation/build-translation-prompt'
import { TranslationError } from '../translation/errors'
import type { ChatMessage, TranslationInput } from '../translation/types'
import { isVocabularyGenerationAction } from '../vocabulary-generation/terms'
import { buildVocabularyGenerationPrompt } from './build-vocabulary-generation-prompt'

export interface ActionPromptOptions {
    /** Look single words up as a dictionary instead of translating them. */
    dictionaryMode?: boolean
    /** The Worker supplies this from its private optional runtime; never from a page message. */
    wordPreviewPrompt?: ChatMessage[] | undefined
}

/** True when the built-in translate action would answer with a dictionary entry for this input. */
export function isDictionaryLookup(text: string, action: ActionSettings | undefined, options: ActionPromptOptions = {}): boolean {
    return options.dictionaryMode === true && (!action || action.kind === 'translate') && isSingleWord(text)
}

/** Messages for one action. The text always comes last, after a blank line, and never inside the instructions. */
export function buildActionPrompt(input: TranslationInput, action?: ActionSettings, options: ActionPromptOptions = {}): ChatMessage[] {
    if (input.wordLookup !== undefined) {
        if (!isWordLookupTerm(input.text) || input.contextualLookup !== undefined || (action && (action.kind !== 'translate' || action.id !== 'translate'))
            || input.wordLookup === 'preview' && !options.wordPreviewPrompt) {
            throw new TranslationError('CONFIG_INVALID', 'Word lookup requires one word and the Translate action.', { reason: 'request-invalid' })
        }
        if (input.wordLookup === 'preview' && options.wordPreviewPrompt) return options.wordPreviewPrompt
        return buildDictionaryPrompt(input)
    }
    if (input.contextualLookup !== undefined) {
        if (action && (action.kind !== 'translate' || action.id !== 'translate')) {
            throw new TranslationError('CONFIG_INVALID', 'Context lookup requires the Translate action.', { reason: 'request-invalid' })
        }
        return buildContextualDictionaryPrompt(input)
    }
    if (isDictionaryLookup(input.text, action, options)) return buildDictionaryPrompt(input)
    if (!action || action.kind === 'translate') return buildTranslationPrompt(input)
    if (isVocabularyGenerationAction(action.kind)) return buildVocabularyGenerationPrompt(input, action.kind)
    const source = input.sourceLanguage === 'auto' ? 'the original language' : languageDisplayName(input.sourceLanguage)
    const target = languageDisplayName(input.targetLanguage)
    let system: string
    let instruction: string
    switch (action.kind) {
        case 'polish':
            system = 'You are a careful copy editor. Return only the revised text, without comments or explanations.'
            instruction = `Revise the text below so that it reads as if a skilled native writer had written it: correct mistakes, cut needless words and let one sentence lead to the next. Keep the meaning, the tone and the paragraph breaks. Do not translate it: write the result in ${source}.`
            break
        case 'summarize':
            system = 'You write short, faithful summaries. Return only the summary, and add nothing that the text does not say.'
            instruction = `Write a summary of the text below in ${target}. Keep the main points and leave out minor details.`
            break
        case 'analyze':
            system = 'You are a language teacher who shows learners how a text is built.'
            instruction = `First give a translation of the text below into ${target}. Then go through the grammar of the original: sentence structure, verb forms and notable phrases. Quote the original words you discuss and write the explanations in ${target}.`
            break
        case 'custom': {
            const parsed = actionSettingsSchema.safeParse(action)
            if (!parsed.success) throw new TranslationError('CONFIG_INVALID', 'The action template is invalid. Open settings to edit it.', { reason: 'action-template-invalid' })
            const values: Record<string, string> = { text: input.text, source, target }
            const expand = (template: string): string => template.replace(/\{\{(text|source|target)\}\}/g, (_match, key: string) => values[key] ?? '')
            return [
                { role: 'system', content: expand(action.systemTemplate ?? '') },
                { role: 'user', content: expand(action.userTemplate ?? '') },
            ]
        }
    }
    return [{ role: 'system', content: system }, { role: 'user', content: `${instruction}\n\n${input.text}` }]
}
