import * as z from 'zod/mini'
import { LANGUAGE_CODE_PATTERN, primaryLanguage } from './language-code'
export * from './language-code'

/**
 * Language tags shared by settings, history and the translation protocol.
 * Kept in a leaf module so feature settings and settings can both import it
 * without a cycle.
 */

export const languageCodeSchema = z
    .string()
    .check(
        z.minLength(2),
        z.maxLength(35),
        z.regex(LANGUAGE_CODE_PATTERN, 'Expected a BCP 47 language tag such as "en" or "zh-Hans"'),
        z.refine((code) => code.toLowerCase() !== 'und', 'Select a specific language.'),
    )

export const sourceLanguageSchema = z.union([z.literal('auto'), languageCodeSchema])

export const targetLanguageSchema = z.union([z.literal('auto'), languageCodeSchema])

/** Regional and writing variants are one language for automatic direction. */

export const autoTargetsSchema = z.object({ first: languageCodeSchema, second: languageCodeSchema }).check(
    z.refine((pair) => primaryLanguage(pair.first) !== primaryLanguage(pair.second), 'Choose two different languages.'),
)
export type AutoTargets = z.infer<typeof autoTargetsSchema>

export const translationSettingsSchema = z.object({
    sourceLanguage: sourceLanguageSchema,
    targetLanguage: targetLanguageSchema,
    autoTargets: autoTargetsSchema,
})

/** A request freezes the pair only when its selected target is automatic. */
export function hasValidAutoTargets(input: { targetLanguage: string; autoTargets?: AutoTargets | undefined }): boolean {
    return input.targetLanguage === 'auto' ? input.autoTargets !== undefined : input.autoTargets === undefined
}

export const translationLanguageSchema = z.object({
    targetLanguage: languageCodeSchema,
    sourceLanguage: z.optional(languageCodeSchema),
    /** `context`: a word taken from a result, in that result's language. `assumed`: guessed from the automatic language pair. */
    sourceKind: z.enum(['explicit', 'detected', 'context', 'assumed', 'unknown']),
    reason: z.optional(z.enum(['ambiguous', 'detection-failed'])),
}).check(z.refine((language) => language.sourceKind === 'unknown'
    ? language.sourceLanguage === undefined : language.sourceLanguage !== undefined, 'Source confidence must match its language.'))
export type TranslationLanguage = z.infer<typeof translationLanguageSchema>
