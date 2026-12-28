import { historyItemV1Schema, vocabularyItemV1Schema, type HistoryItemV1, type VocabularyItemV1 } from '@limid/contracts'
import { MAX_BACKUP_SNAPSHOT_PAGE_BYTES, MAX_BACKUP_SNAPSHOT_PAGE_ITEMS, type BackupSnapshotBlock, type BackupSnapshotManifest, type BackupSnapshotPage, type BackupSnapshotSelection } from '@limid/contracts/backup-snapshot'
import { createHash, randomUUID } from 'node:crypto'
import { vi } from 'vitest'
import type { BackupClient } from '../platform/chrome/runtime/backup-client'
import { vocabularyKey } from './vocabulary-key'

export function backupHistory(index: number, overrides: Partial<HistoryItemV1> = {}): HistoryItemV1 {
    const item = { outputRenderingFormat: 'inherit' as const, favorite: false, schemaVersion: 1 as const, id: `h${index}`, createdAt: index, updatedAt: 10_000 - index, text: `text ${index}`, result: 'r',
        sourceLanguage: 'auto' as const, targetLanguage: 'zh-Hans' as const, actionId: 'translate', actionName: 'Translate', providerId: 'p1', providerName: 'P', modelId: 'm', surface: 'workbench' as const, ...overrides }
    return { ...item, dedupeKey: overrides.dedupeKey ?? createHash('sha256').update(JSON.stringify(['limid.history-key', 2, item.actionId, item.sourceLanguage, item.targetLanguage, item.text])).digest('hex') }
}
export function backupVocabulary(index: number, overrides: Partial<VocabularyItemV1> = {}): VocabularyItemV1 {
    const item = { schemaVersion: 1 as const, id: `v${index}`, term: `term ${index}`, description: 'd', sourceLanguage: 'auto' as const,
        targetLanguage: 'zh-Hans' as const, createdAt: index, updatedAt: 10_000 - index, reviewCount: 0, ...overrides }
    return { ...item, dedupeKey: overrides.dedupeKey ?? vocabularyKey(item.term.trim(), item.sourceLanguage) }
}

/** Copies at create, never pages a mutable source. Distinct real keys match the native unique index. */
export function memoryBackupSnapshots(source: { history: HistoryItemV1[]; vocabulary: VocabularyItemV1[] }): Pick<BackupClient, 'createSnapshot' | 'readSnapshotPage' | 'releaseSnapshot'> {
    const sessions = new Map<string, { history?: HistoryItemV1[]; vocabulary?: VocabularyItemV1[] }>()
    const order = (a: { id: string; updatedAt: number }, b: { id: string; updatedAt: number }): number => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    return {
        createSnapshot: vi.fn((selection: BackupSnapshotSelection): Promise<BackupSnapshotManifest> => {
            const token = randomUUID()
            const rows = {
                ...(selection.history ? { history: source.history.map((item) => historyItemV1Schema.parse(structuredClone(item))).sort(order) } : {}),
                ...(selection.vocabulary ? { vocabulary: source.vocabulary.map((item) => vocabularyItemV1Schema.parse(structuredClone(item))).sort(order) } : {}),
            }
            sessions.set(token, rows)
            return Promise.resolve({ token, counts: { ...(rows.history ? { history: rows.history.length } : {}), ...(rows.vocabulary ? { vocabulary: rows.vocabulary.length } : {}) } })
        }),
        readSnapshotPage: vi.fn((token: string, block: BackupSnapshotBlock, offset: number): Promise<BackupSnapshotPage> => {
            const rows = sessions.get(token)?.[block]
            if (!rows) return Promise.reject(new Error('Unknown test snapshot'))
            let end = Math.min(offset + MAX_BACKUP_SNAPSHOT_PAGE_ITEMS, rows.length)
            for (;;) {
                const page = { token, block, offset, total: rows.length, ...(end < rows.length ? { nextOffset: end } : {}), items: structuredClone(rows.slice(offset, end)) }
                if (new TextEncoder().encode(JSON.stringify({ version: 1, type: 'backup.snapshot.page', payload: page })).byteLength <= MAX_BACKUP_SNAPSHOT_PAGE_BYTES) return Promise.resolve(page as BackupSnapshotPage)
                end -= 1
                if (end <= offset) return Promise.reject(new Error('Test row exceeds page size'))
            }
        }),
        releaseSnapshot: vi.fn((token: string) => { sessions.delete(token); return Promise.resolve() }),
    }
}
