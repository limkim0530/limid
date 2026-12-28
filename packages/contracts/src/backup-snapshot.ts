import * as z from 'zod/mini'
import { MAX_BACKUP_SNAPSHOT_PAGE_ITEMS } from './backup-snapshot-limits'
import { publicErrorSchema } from './errors'
import { HISTORY_MAX_ITEMS } from './feature-settings'
import { historyItemV1Schema } from './history'
import { MAX_VOCABULARY_ITEMS, vocabularyItemV1Schema } from './vocabulary'

export * from './backup-snapshot-limits'

/** Options-only wire protocol. A token identifies frozen rows, never a database version. */
export const backupSnapshotTokenSchema = z.uuid({ version: 'v4' })
export const backupSnapshotBlockSchema = z.enum(['history', 'vocabulary'])
export type BackupSnapshotBlock = z.infer<typeof backupSnapshotBlockSchema>
export const backupSnapshotSelectionSchema = z.strictObject({ history: z.boolean(), vocabulary: z.boolean() })
    .check(z.refine((selection) => selection.history || selection.vocabulary, 'Select at least one data block'))
export type BackupSnapshotSelection = z.infer<typeof backupSnapshotSelectionSchema>

const historyCount = z.int().check(z.minimum(0), z.maximum(HISTORY_MAX_ITEMS))
const vocabularyCount = z.int().check(z.minimum(0), z.maximum(MAX_VOCABULARY_ITEMS))
export const backupSnapshotManifestSchema = z.strictObject({
    token: backupSnapshotTokenSchema,
    counts: z.strictObject({ history: z.optional(historyCount), vocabulary: z.optional(vocabularyCount) })
        .check(z.refine((counts) => counts.history !== undefined || counts.vocabulary !== undefined, 'Missing selected blocks')),
})
export type BackupSnapshotManifest = z.infer<typeof backupSnapshotManifestSchema>

export const backupSnapshotPageSchema = z.discriminatedUnion('block', [
    z.strictObject({
        token: backupSnapshotTokenSchema, block: z.literal('history'), offset: historyCount, total: historyCount,
        nextOffset: z.optional(historyCount), items: z.array(historyItemV1Schema).check(z.maxLength(MAX_BACKUP_SNAPSHOT_PAGE_ITEMS)),
    }),
    z.strictObject({
        token: backupSnapshotTokenSchema, block: z.literal('vocabulary'), offset: vocabularyCount, total: vocabularyCount,
        nextOffset: z.optional(vocabularyCount), items: z.array(vocabularyItemV1Schema).check(z.maxLength(MAX_BACKUP_SNAPSHOT_PAGE_ITEMS)),
    }),
])
export type BackupSnapshotPage = z.infer<typeof backupSnapshotPageSchema>

export const backupSnapshotRequestSchema = z.discriminatedUnion('type', [
    z.strictObject({ version: z.literal(1), type: z.literal('backup.snapshot.create'), payload: backupSnapshotSelectionSchema }),
    z.strictObject({ version: z.literal(1), type: z.literal('backup.snapshot.page'), payload: z.strictObject({
        token: backupSnapshotTokenSchema, block: backupSnapshotBlockSchema,
        offset: z.int().check(z.minimum(0), z.maximum(MAX_VOCABULARY_ITEMS)),
    }) }),
    z.strictObject({ version: z.literal(1), type: z.literal('backup.snapshot.release'), payload: z.strictObject({ token: backupSnapshotTokenSchema }) }),
])
export type BackupSnapshotRequest = z.infer<typeof backupSnapshotRequestSchema>

export const backupSnapshotResponseSchema = z.discriminatedUnion('type', [
    z.strictObject({ version: z.literal(1), type: z.literal('backup.snapshot.created'), payload: backupSnapshotManifestSchema }),
    z.strictObject({ version: z.literal(1), type: z.literal('backup.snapshot.page'), payload: backupSnapshotPageSchema }),
    z.strictObject({ version: z.literal(1), type: z.literal('ok') }),
    z.strictObject({ version: z.literal(1), type: z.literal('error'), payload: z.strictObject({ error: publicErrorSchema }) }),
])
export type BackupSnapshotResponse = z.infer<typeof backupSnapshotResponseSchema>
