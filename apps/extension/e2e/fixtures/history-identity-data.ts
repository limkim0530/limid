import type { HistoryItemV1 } from '@limid/contracts'
import type { BackupFileV1 } from '@limid/contracts/backup'
import { createHash } from 'node:crypto'

/** Independent fixed current JSON encoding; expected digests never use the production helper. */
export function fixtureKey(item: Pick<HistoryItemV1, 'actionId' | 'sourceLanguage' | 'targetLanguage' | 'text'>) {
    const fields = [item.actionId, item.sourceLanguage, item.targetLanguage, item.text]
    return createHash('sha256').update(JSON.stringify(['limid.history-key', 2, ...fields]), 'utf8').digest('hex')
}
export function fixtureRow(id: string, text: string, extra: Partial<HistoryItemV1> = {}): HistoryItemV1 {
    const value = { outputRenderingFormat: 'inherit' as const, favorite: false, schemaVersion: 1 as const, id, text, result: 'Stored fixture result.', createdAt: 10, updatedAt: 20,
        sourceLanguage: 'auto' as const, targetLanguage: 'zh-Hans' as const, actionId: 'translate', actionName: 'Translate',
        providerId: 'e2e', providerName: 'E2E provider', modelId: 'gpt-4o-mini', surface: 'workbench' as const, ...extra }
    return { ...value, dedupeKey: fixtureKey(value) }
}
export const NUL_A = fixtureRow('current-a', 'passage', { actionId: 'a\0auto', actionName: 'NUL action A', sourceLanguage: 'en', favorite: true,
    createdAt: 7, result: 'Original starred A.', usage: { inputTokens: 4, outputTokens: 3 }, resultTruncated: true })
export const NUL_B = fixtureRow('backup-b', 'zh-Hans\0passage', { actionId: 'a', actionName: 'NUL action B', targetLanguage: 'en', favorite: false,
    createdAt: 100, updatedAt: 200, result: 'Independent unstarred B.', usage: { inputTokens: 2, outputTokens: 6 }, resultTruncated: false })
export const CURRENT_NORMAL = fixtureRow('current-normal', 'Normal current passage.', { createdAt: 5, favorite: true, resultTruncated: true })
export const CURRENT_ORDINARY = fixtureRow('current-ordinary', 'Ordinary current history.', {})
export const OCCUPIED_A = { ...fixtureRow('occupied-a', 'Different identity occupying A.', { favorite: true }), dedupeKey: NUL_A.dedupeKey }
export const NEWER_A = { ...NUL_A, id: 'backup-newer-a', dedupeKey: fixtureKey(NUL_A), createdAt: 3, updatedAt: 500, favorite: false,
    result: 'Newer complete A.', usage: { inputTokens: 8, outputTokens: 9 }, resultTruncated: false }
export const EARLIER = fixtureRow('rollback-earlier', 'This row must roll back.', { favorite: false, updatedAt: 300 })
export const BACKUP_ENVELOPE = { format: 'limid-backup' as const, formatVersion: 2 as const, exportedAt: '2026-11-13T20:00:00.000Z', appVersion: '0.1.0', includesApiKeys: false }
export const historyFile = (history: HistoryItemV1[]): BackupFileV1 => ({ ...BACKUP_ENVELOPE, history })
