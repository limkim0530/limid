import * as z from 'zod/mini'
import { encryptedKeysSchema } from './backup-keys'
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION } from './backup-limits'
import { publicErrorSchema } from './errors'
import { HISTORY_MAX_ITEMS } from './feature-settings'
import { historyItemV1Schema } from './history'
import { settingsSchema } from './settings-schema'
import { BACKUP_FILE_FORMAT, HISTORY_FORMAT, isNewerStored, SETTINGS_FORMAT, upgradeStored, VOCABULARY_FORMAT, type StoredFormat } from './stored-formats'
import { MAX_VOCABULARY_ITEMS, vocabularyItemV1Schema } from './vocabulary'

/**
 * Local backup file: one JSON document with up to three optional blocks. Only
 * the Options page reads or writes it; the worker never sees the file, only the
 * per-batch import messages in `history.ts` and `vocabulary.ts`. The cloud files
 * of the sync are valid backups with one block.
 *
 * Published as the `@limid/contracts/backup` subpath, not from the
 * package index: the bundler puts every index module into the chunk the
 * Options page shares with the Side Panel and keeps `.check()` chains even
 * when unused, so an index export would carry these schemas into the Side
 * Panel and the Service Worker.
 */
export * from './backup-keys'
export * from './backup-limits'
/** A block may not hold more entries than the product keeps; the file is refused rather than truncated. */
export const MAX_BACKUP_HISTORY_ITEMS = HISTORY_MAX_ITEMS
export const MAX_BACKUP_VOCABULARY_ITEMS = MAX_VOCABULARY_ITEMS

export const backupFileV1Schema = z.object({
    format: z.literal(BACKUP_FORMAT),
    formatVersion: z.literal(BACKUP_FORMAT_VERSION),
    /** ISO 8601; only shown in the import summary. */
    exportedAt: z.string().check(z.maxLength(40)),
    appVersion: z.string().check(z.maxLength(32)),
    /** Whether `encryptedKeys` is present; the import goes by the block itself. */
    includesApiKeys: z.boolean(),
    settings: z.optional(settingsSchema),
    encryptedKeys: z.optional(encryptedKeysSchema),
    history: z.optional(z.array(historyItemV1Schema).check(z.maxLength(MAX_BACKUP_HISTORY_ITEMS))),
    vocabulary: z.optional(z.array(vocabularyItemV1Schema).check(z.maxLength(MAX_BACKUP_VOCABULARY_ITEMS))),
}).check(z.superRefine((file, ctx) => {
    if (!file.settings && !file.history && !file.vocabulary) {
        ctx.addIssue({ code: 'custom', message: 'The backup contains no data.', params: { reason: 'backup-invalid' } })
    }
    if (file.encryptedKeys && !file.settings) {
        ctx.addIssue({ code: 'custom', path: ['encryptedKeys'], message: 'API keys need the settings they belong to.', params: { reason: 'backup-invalid' } })
    }
}))

export type BackupFileV1 = z.infer<typeof backupFileV1Schema>

/** Stable sub-codes for a file that cannot be imported; all are CONFIG_INVALID. */
export const BACKUP_PROBLEMS = ['backup-not-ours', 'backup-unsupported', 'backup-invalid', 'backup-too-large'] as const
export type BackupProblem = (typeof BACKUP_PROBLEMS)[number]

export type BackupReadResult = { ok: true; file: BackupFileV1 } | { ok: false; reason: BackupProblem }

/**
 * Identification first, full validation second, so "not a backup of this
 * extension", "made by a newer version" and "more entries than the product
 * keeps" each get their own sub-code instead of a generic failure. What an
 * older version exported is upgraded in between.
 */
export function readBackup(raw: unknown): BackupReadResult {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'backup-invalid' }
    if ((raw as { format?: unknown }).format !== BACKUP_FORMAT) return { ok: false, reason: 'backup-not-ours' }
    const candidate = upgradeStored(BACKUP_FILE_FORMAT, raw) as { formatVersion?: unknown; settings?: unknown; history?: unknown; vocabulary?: unknown }
    if (candidate.formatVersion !== BACKUP_FORMAT_VERSION) return { ok: false, reason: 'backup-unsupported' }
    if ((Array.isArray(candidate.history) && candidate.history.length > MAX_BACKUP_HISTORY_ITEMS)
        || (Array.isArray(candidate.vocabulary) && candidate.vocabulary.length > MAX_BACKUP_VOCABULARY_ITEMS)) {
        return { ok: false, reason: 'backup-too-large' }
    }
    const newer = (format: StoredFormat, items: unknown): boolean => Array.isArray(items) && items.some((item) => isNewerStored(format, item))
    if (isNewerStored(SETTINGS_FORMAT, candidate.settings) || newer(HISTORY_FORMAT, candidate.history) || newer(VOCABULARY_FORMAT, candidate.vocabulary)) {
        return { ok: false, reason: 'backup-unsupported' }
    }
    const upgraded = (format: StoredFormat, items: unknown): unknown => Array.isArray(items) ? items.map((item) => upgradeStored(format, item)) : items
    const parsed = backupFileV1Schema.safeParse({
        ...candidate,
        ...('settings' in candidate ? { settings: upgradeStored(SETTINGS_FORMAT, candidate.settings) } : {}),
        ...('history' in candidate ? { history: upgraded(HISTORY_FORMAT, candidate.history) } : {}),
        ...('vocabulary' in candidate ? { vocabulary: upgraded(VOCABULARY_FORMAT, candidate.vocabulary) } : {}),
    })
    return parsed.success ? { ok: true, file: parsed.data } : { ok: false, reason: 'backup-invalid' }
}

const importErrorResponse = z.object({ version: z.literal(1), type: z.literal('error'), payload: z.object({ error: publicErrorSchema }) })

/** Wire shape of `HistoryImportResult` / `VocabularyImportResult` (declared as interfaces next to their messages). */
export const historyImportResultSchema = z.object({
    added: z.int().check(z.nonnegative()),
    updated: z.int().check(z.nonnegative()),
    skipped: z.int().check(z.nonnegative()),
    overflow: z.int().check(z.nonnegative()),
    pruned: z.int().check(z.nonnegative()),
})

export const vocabularyImportResultSchema = z.object({
    added: z.int().check(z.nonnegative()),
    updated: z.int().check(z.nonnegative()),
    skipped: z.int().check(z.nonnegative()),
    overflow: z.int().check(z.nonnegative()),
})

/**
 * Replies to the `history.import` / `vocabulary.import` batches, validated only
 * by the Options backup client. They live here, not next to the page unions, so
 * the Side Panel bundle never carries them.
 */
export const historyImportResponseSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('history.imported'), payload: historyImportResultSchema }),
    importErrorResponse,
])

export const vocabularyImportResponseSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('vocabulary.imported'), payload: vocabularyImportResultSchema }),
    importErrorResponse,
])
