import { describe, expect, it } from 'vitest'
import { MAX_BACKUP_FILE_BYTES as compatibleLimit } from './backup'
import { MAX_BACKUP_FILE_BYTES } from './backup-limits'
import { backupExportError, backupSnapshotManifestSchema, backupSnapshotPageSchema, backupSnapshotRequestSchema, backupSnapshotResponseSchema,
    BACKUP_EXPORT_PROBLEMS, MAX_BACKUP_SNAPSHOT_PAGE_BYTES, MAX_BACKUP_SNAPSHOT_PAGE_ITEMS } from './backup-snapshot'
import { historyItemV1Schema, historyResponseSchema } from './history'
import { vocabularyQuickResponseSchema, vocabularyResponseSchema } from './vocabulary'

const token = '02c4baf2-e1a0-4be0-8522-eeb32011275b'
const history = { outputRenderingFormat: 'inherit' as const, favorite: false, schemaVersion: 1, id: 'h', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, text: 'hello', result: 'r',
    sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'P', modelId: 'm', surface: 'workbench' }
const create = (payload: unknown) => ({ version: 1, type: 'backup.snapshot.create', payload })
describe('Options backup snapshot wire', () => {
    it('shares the real budgets without importing a file format into the snapshot protocol', () => {
        expect(MAX_BACKUP_FILE_BYTES).toBe(67_108_864)
        expect(compatibleLimit).toBe(MAX_BACKUP_FILE_BYTES)
        expect(MAX_BACKUP_SNAPSHOT_PAGE_BYTES).toBe(4_194_304)
        expect(MAX_BACKUP_SNAPSHOT_PAGE_ITEMS).toBe(100)
    })
    it.each([{ history: false, vocabulary: false }, { history: true }, { history: 1, vocabulary: false }, { history: true, vocabulary: false, owner: 'forged' }])('rejects invalid selection %j', (selection) => {
        expect(backupSnapshotRequestSchema.safeParse(create(selection)).success).toBe(false)
    })
    it('accepts selected empty blocks and the actual history/vocabulary capacity boundaries', () => {
        for (const counts of [{ history: 0 }, { vocabulary: 0 }, { history: 5000, vocabulary: 10_000 }]) expect(backupSnapshotManifestSchema.safeParse({ token, counts }).success).toBe(true)
        for (const counts of [{}, { history: 5001 }, { vocabulary: 10_001 }, { history: -1 }, { history: 1.5 }, { settings: 0 }]) expect(backupSnapshotManifestSchema.safeParse({ token, counts }).success).toBe(false)
    })
    it.each(['revision', '02c4baf2-e1a0-1be0-8522-eeb32011275b', '02c4baf2-e1a0-4be0-1522-eeb32011275b', ''])('requires unpredictable V4 UUID shape, rejecting %s', (badToken) => {
        expect(backupSnapshotManifestSchema.safeParse({ token: badToken, counts: { history: 0 } }).success).toBe(false)
    })
    it.each([{ block: 'settings', offset: 0 }, { block: 'history', offset: 0.5 }, { block: 'history', offset: -1 }, { block: 'history', offset: 10_001 }])('closes page blocks and offsets %j', (patch) => {
        expect(backupSnapshotRequestSchema.safeParse({ version: 1, type: 'backup.snapshot.page', payload: { token, ...patch } }).success).toBe(false)
    })
    it('matches row types, caps each page, and keeps snapshot responses out of ordinary page unions', () => {
        const payload = { token, block: 'history', offset: 0, total: 1, items: [history] }
        expect(backupSnapshotPageSchema.safeParse(payload).success).toBe(true)
        expect(backupSnapshotPageSchema.safeParse({ ...payload, block: 'vocabulary' }).success).toBe(false)
        expect(backupSnapshotPageSchema.safeParse({ ...payload, items: Array.from({ length: 101 }, () => history) }).success).toBe(false)
        const response = { version: 1, type: 'backup.snapshot.page', payload }
        expect(backupSnapshotResponseSchema.safeParse(response).success).toBe(true)
        for (const schema of [historyResponseSchema, vocabularyResponseSchema, vocabularyQuickResponseSchema]) expect(schema.safeParse(response).success).toBe(false)
    })
    it('preserves the existing legal NUL input domain for the independent key-compatibility candidate', () => {
        expect(historyItemV1Schema.safeParse({ ...history, actionId: 'a\u0000auto', sourceLanguage: 'en', text: 'passage' }).success).toBe(true)
        expect(historyItemV1Schema.safeParse({ ...history, actionId: 'a', targetLanguage: 'en', text: 'zh-Hans\u0000passage' }).success).toBe(true)
    })
    it('keeps failure reasons/codes safe and makes corrupted exports non-retryable', () => {
        for (const reason of BACKUP_EXPORT_PROBLEMS) {
            expect(backupSnapshotResponseSchema.safeParse({ version: 1, type: 'error', payload: { error: backupExportError(reason) } }).success).toBe(true)
        }
        expect(backupExportError('backup-export-invalid')).toMatchObject({ code: 'STORAGE_FAILED', retryable: false })
        expect(backupExportError('backup-too-large')).toMatchObject({ code: 'CONFIG_INVALID', retryable: false })
    })
})
