import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'
import { MAX_HISTORY_RESULT_LENGTH, MAX_IMPORT_BATCH } from './history'
import { languageCodeSchema, sourceLanguageSchema } from './language'
import { countCodePoints } from './translation-port'
import { MAX_VOCABULARY_GENERATION_WORDS } from './vocabulary-generation-limits'

/** Newest entries a vocabulary search scans before reporting `truncated`. */
export const VOCABULARY_SCAN_LIMIT = 2_000
/** Maximum number of distinct words in a local review round. */
export const VOCABULARY_REVIEW_SIZE = 10

/**
 * Vocabulary: words and short phrases the user saved, with the explanation they
 * got at the time. Stored next to history in the worker's IndexedDB; never
 * opened by content scripts.
 *
 * Extension pages get the base requests; import is Options-only and review
 * is Side Panel-only. Content scripts (the Quick UI) may only collect, look
 * up and forget the term on their own card. The worker decides by sender.
 */

/** Opaque random string after a committed change; legacy numbers/missing values need no migration. Notification only, never a data version; no-ops do not bump it. */
export const VOCABULARY_REVISION_KEY = 'vocabulary.revision' as const

/** Kept equal to the Core constant of the same name (locked by a test). */
export const MAX_VOCABULARY_TERM_CODE_POINTS = 100
export const MAX_VOCABULARY_ITEMS = 10_000
export const MAX_VOCABULARY_PAGE_SIZE = 100
export const MAX_VOCABULARY_QUERY_LENGTH = 200

/** Bounds of one `vocabulary.match` request; the page script mirrors them, locked by a test. */
export const MAX_VOCABULARY_MATCH_TEXTS = 200
export const MAX_VOCABULARY_MATCH_TEXT_LENGTH = 10_000

const idSchema = z.string().check(z.minLength(1), z.maxLength(64))

/** A single-line term; the worker normalises whitespace before storing. */
export const vocabularyTermSchema = z
    .string()
    .check(
        z.trim(),
        z.minLength(1),
        z.maxLength(400),
        z.refine((value) => !/[\r\n]/.test(value), 'A term must be on one line'),
        z.refine((value) => countCodePoints(value) <= MAX_VOCABULARY_TERM_CODE_POINTS, `A term may have at most ${MAX_VOCABULARY_TERM_CODE_POINTS} characters`),
    )

export const vocabularyItemV1Schema = z.object({
    schemaVersion: z.literal(1),
    id: idSchema,
    /** SHA-256 hex over the primary source language and the lower-cased normalised term; unique per store. */
    dedupeKey: z.string().check(z.regex(/^[0-9a-f]{64}$/, 'Expected a SHA-256 hex digest')),
    term: vocabularyTermSchema,
    /** The translation or dictionary entry shown when the term was saved. */
    description: z.string().check(z.maxLength(MAX_HISTORY_RESULT_LENGTH)),
    sourceLanguage: sourceLanguageSchema,
    targetLanguage: languageCodeSchema,
    createdAt: z.number().check(z.nonnegative()),
    updatedAt: z.number().check(z.nonnegative()),
    /** Subsequent completed lookups and explicit answer reveals in review rounds. */
    reviewCount: z.int().check(z.nonnegative()),
})

export type VocabularyItemV1 = z.infer<typeof vocabularyItemV1Schema>

/** Side Panel writing preview: no explanation, private keys or timestamps. */
export const vocabularyGenerationWordSchema = z.strictObject({
    id: idSchema,
    term: vocabularyTermSchema.check(z.refine((term) => term === term.normalize('NFC').replace(/\s+/g, ' ').trim(), 'Expected a normalised term')),
    sourceLanguage: sourceLanguageSchema,
    reviewCount: z.int().check(z.nonnegative()),
})
export type VocabularyGenerationWord = z.infer<typeof vocabularyGenerationWordSchema>
export const vocabularyGenerationWordsSchema = z.array(vocabularyGenerationWordSchema).check(
    z.maxLength(MAX_VOCABULARY_GENERATION_WORDS),
    z.refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Word IDs must be unique'),
    z.refine((items) => new Set(items.map((item) => item.term.toLowerCase())).size === items.length, 'Terms must be unique'),
)

export const newVocabularyEntrySchema = z.pick(vocabularyItemV1Schema, { term: true, description: true, sourceLanguage: true, targetLanguage: true })

export type NewVocabularyEntry = z.infer<typeof newVocabularyEntrySchema>

export const vocabularyCursorSchema = z.object({
    updatedAt: z.number().check(z.nonnegative()),
    id: idSchema,
})

export type VocabularyCursor = z.infer<typeof vocabularyCursorSchema>

export const vocabularyListQuerySchema = z.object({
    limit: z.int().check(z.minimum(1), z.maximum(MAX_VOCABULARY_PAGE_SIZE)),
    cursor: z.optional(vocabularyCursorSchema),
    query: z.optional(z.string().check(z.maxLength(MAX_VOCABULARY_QUERY_LENGTH))),
})

export type VocabularyListQuery = z.infer<typeof vocabularyListQuerySchema>

export const vocabularyPageSchema = z.object({
    items: z.array(vocabularyItemV1Schema).check(z.maxLength(MAX_VOCABULARY_PAGE_SIZE)),
    nextCursor: z.optional(vocabularyCursorSchema),
    /** True when a search stopped at the scan limit before filling the page. */
    truncated: z.boolean(),
})

export type VocabularyPage = z.infer<typeof vocabularyPageSchema>

/** The subset content scripts may send. */
export const VOCABULARY_QUICK_REQUEST_TYPES = ['vocabulary.collect', 'vocabulary.lookup', 'vocabulary.forget', 'vocabulary.match'] as const

export const vocabularyRequestSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('vocabulary.collect'), payload: newVocabularyEntrySchema }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.lookup'), payload: z.object({ term: vocabularyTermSchema, sourceLanguage: sourceLanguageSchema }) }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.forget'), id: idSchema }),
    /** Content scripts only: which parts of the page's own text are saved words. The language is a page claim the worker normalises. */
    z.object({
        version: z.literal(1), type: z.literal('vocabulary.match'),
        payload: z.object({
            texts: z.array(z.object({ text: z.string().check(z.minLength(1), z.maxLength(MAX_VOCABULARY_MATCH_TEXT_LENGTH)), language: z.string().check(z.minLength(1), z.maxLength(35)) }))
                .check(z.minLength(1), z.maxLength(MAX_VOCABULARY_MATCH_TEXTS)),
        }),
    }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.list'), payload: vocabularyListQuerySchema }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.stats') }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.clear') }),
    /** Review operations are Side Panel-only; they never enter the Quick UI subset. */
    z.object({ version: z.literal(1), type: z.literal('vocabulary.sample') }),
    z.strictObject({ version: z.literal(1), type: z.literal('vocabulary.generation.words') }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.review'), id: idSchema }),
    /** One backup batch; Options page only, never in `VOCABULARY_QUICK_REQUEST_TYPES`. */
    z.object({ version: z.literal(1), type: z.literal('vocabulary.import'), payload: z.object({ items: z.array(vocabularyItemV1Schema).check(z.minLength(1), z.maxLength(MAX_IMPORT_BATCH)) }) }),
])

export type VocabularyRequest = z.infer<typeof vocabularyRequestSchema>

/** Outcome of one import batch; `overflow` counts entries left out because the vocabulary is full. The schema lives in `backup.ts`. */
export interface VocabularyImportResult {
    added: number
    updated: number
    skipped: number
    overflow: number
}

/** Positions in the texts the page sent, one flat ascending list of start and end pairs per text; no words, entries or counts. */
export interface VocabularyMatches {
    matches: number[][]
}

const itemResponse = z.object({ version: z.literal(1), type: z.literal('vocabulary.item'), payload: z.object({ item: vocabularyItemV1Schema, created: z.boolean() }) })
const lookupResponse = z.object({ version: z.literal(1), type: z.literal('vocabulary.lookup'), payload: z.object({ item: z.optional(vocabularyItemV1Schema) }) })
const okResponse = z.object({ version: z.literal(1), type: z.literal('ok') })
const errorResponse = z.object({ version: z.literal(1), type: z.literal('error'), payload: z.object({ error: publicErrorSchema }) })

/** Replies the Quick UI can receive; it never imports the full union. */
export const vocabularyQuickResponseSchema = z.discriminatedUnion('type', [itemResponse, lookupResponse, okResponse, errorResponse])

export type VocabularyQuickResponse = z.infer<typeof vocabularyQuickResponseSchema>

/** Replies to the page requests. The Side Panel validates with this union; it carries no import vocabulary. */
export const vocabularyResponseSchema = z.discriminatedUnion('type', [
    itemResponse,
    lookupResponse,
    z.object({ version: z.literal(1), type: z.literal('vocabulary.page'), payload: vocabularyPageSchema }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.stats'), payload: z.object({ count: z.int().check(z.nonnegative()) }) }),
    z.strictObject({ version: z.literal(1), type: z.literal('vocabulary.generation.words'), payload: z.strictObject({ items: vocabularyGenerationWordsSchema }) }),
    z.object({ version: z.literal(1), type: z.literal('vocabulary.reviewed'), payload: z.object({ item: z.optional(vocabularyItemV1Schema) }) }),
    okResponse,
    errorResponse,
])

/**
 * Everything the worker may answer; the `vocabulary.imported` reply is validated only through the `@limid/contracts/backup` subpath, and `vocabulary.matched` by the page script without a schema.
 */
export type VocabularyResponse = z.infer<typeof vocabularyResponseSchema> | { version: 1; type: 'vocabulary.imported'; payload: VocabularyImportResult }
    | { version: 1; type: 'vocabulary.matched'; payload: VocabularyMatches }
