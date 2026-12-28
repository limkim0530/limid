import * as z from 'zod/mini'
import type { SettingsProjectionV1 } from './settings'
import { autoTargetsSchema, hasValidAutoTargets, languageCodeSchema, sourceLanguageSchema, targetLanguageSchema, translationLanguageSchema } from './language'
import type { PublicError } from './errors'
import type { WorkbenchSettings } from './settings-schema'
import { MAX_HISTORY_RESULT_LENGTH } from './history'
import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, MAX_TRANSLATION_TEXT_LENGTH } from './translation-limits'
import { contextualLookupRangeSchema, isValidContextualLookup } from './contextual-lookup'
import { outputRenderingFormatSchema } from './output-rendering'
import { isValidWordLookup } from './word-lookup'

export const SETTINGS_PORT_V1 = 'settings.v1'

/**
 * Worker -> page/content-script pushes on the settings port: the redacted
 * settings projection, and a vocabulary change signal so a Quick UI card can
 * refresh its "Save word" state (content scripts cannot observe
 * `chrome.storage.session`).
 */
export type SettingsPortMessageV1 =
    | { version: 1; type: 'settings.projection'; payload: SettingsProjectionV1 }
    | { version: 1; type: 'vocabulary.changed' }

export const workbenchSnapshotSchema = z.object({
    text: z.string().check(z.maxLength(MAX_TRANSLATION_TEXT_LENGTH), z.refine((value) => countCodePoints(value) <= MAX_TRANSLATION_TEXT_CODE_POINTS, `Text exceeds ${MAX_TRANSLATION_TEXT_CODE_POINTS.toLocaleString('en')} characters.`)),
    sourceLanguage: sourceLanguageSchema,
    targetLanguage: targetLanguageSchema,
    autoTargets: z.optional(autoTargetsSchema),
    lookupSourceLanguage: z.optional(languageCodeSchema),
    language: z.optional(translationLanguageSchema),
    providerId: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
    modelId: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
    actionId: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
    contextualLookup: z.optional(contextualLookupRangeSchema),
    wordLookup: z.optional(z.literal('details')),
    result: z.string().check(z.maxLength(MAX_HISTORY_RESULT_LENGTH)),
    outputRenderingFormat: outputRenderingFormatSchema,
    /** Known truncation of this result; absent means unknown. */
    resultTruncated: z.optional(z.boolean()),
    status: z.enum(['idle', 'completed', 'cancelled', 'failed']),
}).check(z.refine((snapshot) => snapshot.contextualLookup === undefined
    || (snapshot.actionId === 'translate' && isValidContextualLookup(snapshot.text, snapshot.contextualLookup)), 'Invalid context lookup'), z.refine(isValidWordLookup, 'Invalid word lookup'),
    z.refine(hasValidAutoTargets, 'Automatic targets must include the frozen language pair.'),
    z.refine((snapshot) => snapshot.lookupSourceLanguage === undefined || snapshot.wordLookup === 'details', 'Source hints require word details'),
    z.refine((snapshot) => snapshot.targetLanguage !== 'auto' || !snapshot.result || snapshot.language !== undefined, 'An automatic result requires its actual language.'))

export const handoffSchema = z.object({
    id: z.string().check(z.minLength(1), z.maxLength(64)),
    createdAt: z.number().check(z.nonnegative()),
    snapshot: workbenchSnapshotSchema,
})

export const workbenchSessionSchema = z.object({
    schemaVersion: z.literal(2),
    draft: z.optional(workbenchSnapshotSchema),
    pending: z.optional(handoffSchema),
})

export const workbenchRequestSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('workbench.settings.get') }),
    z.object({ version: z.literal(1), type: z.literal('workbench.handoff'), payload: workbenchSnapshotSchema }),
    z.object({ version: z.literal(1), type: z.literal('workbench.session.get'), windowId: z.int().check(z.nonnegative()) }),
    z.object({ version: z.literal(1), type: z.literal('workbench.session.save'), windowId: z.int().check(z.nonnegative()), payload: workbenchSnapshotSchema }),
    z.object({ version: z.literal(1), type: z.literal('workbench.handoff.consume'), windowId: z.int().check(z.nonnegative()), id: z.string().check(z.minLength(1), z.maxLength(64)) }),
])

export type WorkbenchSnapshot = z.infer<typeof workbenchSnapshotSchema>
export type WorkbenchSession = z.infer<typeof workbenchSessionSchema>
export type Handoff = z.infer<typeof handoffSchema>
export type WorkbenchRequest = z.infer<typeof workbenchRequestSchema>

export type WorkbenchResponse =
    | { version: 1; type: 'workbench.settings'; payload: WorkbenchSettings }
    | { version: 1; type: 'workbench.session'; payload: WorkbenchSession; consumed?: boolean }
    | { version: 1; type: 'ok' }
    | { version: 1; type: 'error'; payload: { error: PublicError } }

export function workbenchSessionKey(windowId: number): string {
    return `workbench.window.${windowId}`
}
