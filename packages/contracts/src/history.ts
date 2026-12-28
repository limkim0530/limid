import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'
import { languageCodeSchema, sourceLanguageSchema } from './language'
import { tokenUsageSchema } from './translation-port'
import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, MAX_TRANSLATION_TEXT_LENGTH } from './translation-limits'
import { contextualLookupRangeSchema, isValidContextualLookup } from './contextual-lookup'
import { outputRenderingFormatSchema } from './output-rendering'
import { isValidWordLookup } from './word-lookup'

/**
 * Persistent translation history.
 *
 * The Service Worker is the only reader and writer of the IndexedDB store.
 * Extension pages talk to it with the `history.*` requests below; content
 * scripts never see these messages.
 */

/** `chrome.storage.session` key bumped after every write so open UIs can refresh. */
export const HISTORY_REVISION_KEY = 'history.revision' as const

export const HISTORY_SURFACES = ['quick', 'workbench'] as const
export type HistorySurface = (typeof HISTORY_SURFACES)[number]
export const HISTORY_FILTERS = ['all', 'favorites'] as const
export type HistoryFilter = (typeof HISTORY_FILTERS)[number]

export const MAX_HISTORY_RESULT_LENGTH = 400_000

/** Newest records a history search scans before reporting `truncated`. */
export const HISTORY_SCAN_LIMIT = 2_000
export const MAX_HISTORY_PAGE_SIZE = 100
export const MAX_HISTORY_QUERY_LENGTH = 200
/** Entries per `history.import` / `vocabulary.import` message; one batch is one IndexedDB transaction. */
export const MAX_IMPORT_BATCH = 100

const idSchema = z.string().check(z.minLength(1), z.maxLength(64))

const historyTextSchema = z
    .string()
    .check(
        z.minLength(1),
        z.maxLength(MAX_TRANSLATION_TEXT_LENGTH),
        z.refine((value) => countCodePoints(value) <= MAX_TRANSLATION_TEXT_CODE_POINTS, `Text exceeds ${MAX_TRANSLATION_TEXT_CODE_POINTS} code points`),
    )

export const historyItemV1Schema = z.object({
    schemaVersion: z.literal(1),
    id: idSchema,
    /** Current single-candidate SHA-256 locator; compare raw fields and the optional range for identity. */
    dedupeKey: z.string().check(z.regex(/^[0-9a-f]{64}$/, 'Expected a SHA-256 hex digest')),
    createdAt: z.number().check(z.nonnegative()),
    updatedAt: z.number().check(z.nonnegative()),
    text: historyTextSchema,
    result: z.string().check(z.maxLength(MAX_HISTORY_RESULT_LENGTH)),
    outputRenderingFormat: outputRenderingFormatSchema,
    /** Belongs to this result, independently of the history search scan limit. */
    resultTruncated: z.optional(z.boolean()),
    /** Explicit in every current row; new records start unstarred. */
    favorite: z.boolean(),
    sourceLanguage: sourceLanguageSchema,
    targetLanguage: languageCodeSchema,
    actionId: idSchema,
    contextualLookup: z.optional(contextualLookupRangeSchema),
    wordLookup: z.optional(z.literal('details')),
    actionName: z.string().check(z.minLength(1), z.maxLength(100)),
    providerId: idSchema,
    providerName: z.string().check(z.minLength(1), z.maxLength(100)),
    modelId: z.string().check(z.minLength(1), z.maxLength(200)),
    usage: z.optional(tokenUsageSchema),
    surface: z.enum(HISTORY_SURFACES),
}).check(z.refine((item) => item.contextualLookup === undefined
    || (item.actionId === 'translate' && isValidContextualLookup(item.text, item.contextualLookup)), 'Invalid context lookup'), z.refine(isValidWordLookup, 'Invalid word lookup'))

export type HistoryItemV1 = z.infer<typeof historyItemV1Schema>

/** What a translation surface hands to the repository; id, timestamps and the dedupe key are derived there. */
export type NewHistoryEntry = Omit<HistoryItemV1, 'schemaVersion' | 'id' | 'dedupeKey' | 'createdAt' | 'updatedAt' | 'favorite'>

export const historyCursorSchema = z.object({
    updatedAt: z.number().check(z.nonnegative()),
    id: idSchema,
})

export type HistoryCursor = z.infer<typeof historyCursorSchema>

export const historyListQuerySchema = z.object({
    limit: z.int().check(z.minimum(1), z.maximum(MAX_HISTORY_PAGE_SIZE)),
    cursor: z.optional(historyCursorSchema),
    query: z.optional(z.string().check(z.maxLength(MAX_HISTORY_QUERY_LENGTH))),
    filter: z.optional(z.enum(HISTORY_FILTERS)),
})

export type HistoryListQuery = z.infer<typeof historyListQuerySchema>

export const historyPageSchema = z.object({
    items: z.array(historyItemV1Schema).check(z.maxLength(MAX_HISTORY_PAGE_SIZE)),
    /** Present when more entries exist beyond this page (or beyond the scan limit for a search). */
    nextCursor: z.optional(historyCursorSchema),
    /** True when a search stopped at the scan limit before filling the page. */
    truncated: z.boolean(),
})

export type HistoryPage = z.infer<typeof historyPageSchema>

export const historyStatsSchema = z.object({
    count: z.int().check(z.nonnegative()),
    favoriteCount: z.int().check(z.nonnegative()),
}).check(z.refine((stats) => stats.favoriteCount <= stats.count, 'Starred count exceeds total count'))
export type HistoryStats = z.infer<typeof historyStatsSchema>

export const historyRequestSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('history.list'), payload: historyListQuerySchema }),
    z.object({ version: z.literal(1), type: z.literal('history.stats') }),
    z.object({ version: z.literal(1), type: z.literal('history.favorite.set'), id: idSchema, favorite: z.boolean() }),
    z.object({ version: z.literal(1), type: z.literal('history.delete'), id: idSchema }),
    z.object({ version: z.literal(1), type: z.literal('history.clear') }),
    /** One backup batch; Options page only. The worker re-derives every dedupe key. */
    z.object({ version: z.literal(1), type: z.literal('history.import'), payload: z.object({ items: z.array(historyItemV1Schema).check(z.minLength(1), z.maxLength(MAX_IMPORT_BATCH)) }) }),
])

export type HistoryRequest = z.infer<typeof historyRequestSchema>

/** Outcome of one import batch: how many entries were added, replaced by a newer copy, or left as they were. The schema lives in `backup.ts`. */
export interface HistoryImportResult {
    added: number
    updated: number
    skipped: number
    overflow: number
    pruned: number
}

/** Replies to the page requests. Every extension page validates with this union; it carries no import vocabulary. */
export const historyResponseSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('history.page'), payload: historyPageSchema }),
    z.object({ version: z.literal(1), type: z.literal('history.stats'), payload: historyStatsSchema }),
    z.object({ version: z.literal(1), type: z.literal('history.favorite'), payload: z.object({ item: z.optional(historyItemV1Schema) }) }),
    z.object({ version: z.literal(1), type: z.literal('ok') }),
    z.object({ version: z.literal(1), type: z.literal('error'), payload: z.object({ error: publicErrorSchema }) }),
])

/**
 * Everything the worker may answer. The `history.imported` reply is validated
 * only by the Options backup client, with `historyImportResponseSchema` from
 * the `@limid/contracts/backup` subpath: the Side Panel shares the regular
 * history client and its bundle must not carry the import message names.
 */
export type HistoryResponse = z.infer<typeof historyResponseSchema> | { version: 1; type: 'history.imported'; payload: HistoryImportResult }
