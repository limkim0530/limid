import * as z from 'zod/mini'
import { autoTargetsSchema, hasValidAutoTargets, languageCodeSchema, sourceLanguageSchema, targetLanguageSchema, translationLanguageSchema } from './language'
import { generationPreferencesSchema } from './generation-preferences'
import { outputRenderingFormatSchema } from './output-rendering'
import { contextualLookupRangeSchema, isValidContextualLookup } from './contextual-lookup'
import { providerSettingsSchema } from './settings-schema'
import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS } from './translation-limits'
import { isValidWordLookup, wordLookupModeSchema } from './word-lookup'

export { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, MAX_TRANSLATION_TEXT_LENGTH } from './translation-limits'

export const TRANSLATION_PORT_V1 = 'translation.v1' as const

const requestIdSchema = z.string().check(z.minLength(1), z.maxLength(64))

const translationTextSchema = z
    .string()
    .check(
        z.minLength(1),
        z.refine((text) => text.trim().length > 0, 'Text must not be blank'),
        z.refine((text) => countCodePoints(text) <= MAX_TRANSLATION_TEXT_CODE_POINTS, `Text exceeds ${MAX_TRANSLATION_TEXT_CODE_POINTS} code points`),
    )

/**
 * Client -> Worker. Unknown fields are stripped; unknown `version` or `type` fail
 * validation. A translation never carries keys, URLs, headers or prompt text: only
 * what the worker needs to look the rest up from trusted storage. `translation.test`
 * is the one exception: the Options page sends the provider as filled in, and the
 * worker refuses it from anywhere else.
 */
export const translationClientMessageV1Schema = z.discriminatedUnion('type', [
    z.object({
        version: z.literal(1),
        type: z.literal('translation.start'),
        requestId: requestIdSchema,
        payload: z.object({
            text: translationTextSchema,
            sourceLanguage: sourceLanguageSchema,
            targetLanguage: targetLanguageSchema,
            autoTargets: z.optional(autoTargetsSchema),
            lookupSourceLanguage: z.optional(languageCodeSchema),
            providerId: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
            modelId: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
            actionId: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
            contextualLookup: z.optional(contextualLookupRangeSchema),
            wordLookup: z.optional(wordLookupModeSchema),
            settingsRevision: z.optional(z.int().check(z.nonnegative())),
            forceRefresh: z.optional(z.literal(true)),
        }).check(z.refine((payload) => payload.contextualLookup === undefined
            || (payload.actionId === 'translate' && isValidContextualLookup(payload.text, payload.contextualLookup)), 'Invalid context lookup'), z.refine(isValidWordLookup, 'Invalid word lookup'),
            z.refine(hasValidAutoTargets, 'Automatic targets must include the frozen language pair.'),
            z.refine((payload) => payload.lookupSourceLanguage === undefined || payload.wordLookup !== undefined, 'Source hints require word lookup')),
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('translation.test'),
        requestId: requestIdSchema,
        payload: z.object({ provider: providerSettingsSchema }),
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('translation.cancel'),
        requestId: requestIdSchema,
    }),
])

export type TranslationClientMessageV1 = z.infer<typeof translationClientMessageV1Schema>
export type TranslationStartMessageV1 = Extract<TranslationClientMessageV1, { type: 'translation.start' }>

export const tokenUsageSchema = z.object({
    inputTokens: z.optional(z.int().check(z.minimum(0))),
    outputTokens: z.optional(z.int().check(z.minimum(0))),
})

export type TokenUsage = z.infer<typeof tokenUsageSchema>

export const translationResolutionSchema = z.object({
    language: translationLanguageSchema,
    providerId: z.string().check(z.minLength(1), z.maxLength(64)),
    modelId: z.string().check(z.minLength(1), z.maxLength(200)),
    actionId: z.string().check(z.minLength(1), z.maxLength(64)),
    outputRenderingFormat: outputRenderingFormatSchema,
    effectivePreferences: generationPreferencesSchema,
    /** Set when the translate action answered with a dictionary entry for a single word. */
    dictionary: z.optional(z.literal(true)),
    warnings: z.array(z.object({
        code: z.enum(['UNSUPPORTED_OPTION', 'OUT_OF_RANGE', 'CONFLICTING_OPTION']),
        field: z.string(),
        message: z.string(),
        /** Stable sub-code plus the bound that was violated; the UI localizes from these. */
        reason: z.optional(z.string().check(z.maxLength(64))),
        min: z.optional(z.number()),
        max: z.optional(z.number()),
        value: z.optional(z.string().check(z.maxLength(100))),
    })),
})

export type TranslationResolution = z.infer<typeof translationResolutionSchema>

/** A completed translation remains usable when its history record could not be saved. */
export const HISTORY_WARNINGS = ['history-capacity', 'history-failed'] as const
export type HistoryWarning = (typeof HISTORY_WARNINGS)[number]
