import type { HistoryImportResult, HistoryItemV1, HistoryRequest, VocabularyImportResult, VocabularyItemV1, VocabularyRequest } from '@limid/contracts'
import { historyImportResponseSchema, vocabularyImportResponseSchema } from '@limid/contracts/backup'
import {
    BACKUP_SNAPSHOT_MESSAGE_TIMEOUT_MS, backupExportError, backupSnapshotResponseSchema, MAX_BACKUP_SNAPSHOT_PAGE_BYTES,
    type BackupSnapshotBlock, type BackupSnapshotManifest, type BackupSnapshotPage, type BackupSnapshotRequest, type BackupSnapshotResponse, type BackupSnapshotSelection,
} from '@limid/contracts/backup-snapshot'
import { invalidResponse, RequestError } from './request-error'

/**
 * Options-page client for the backup import batches. Kept apart from `history-client` / `vocabulary-client` on
 * purpose: those are shared with the Side Panel, whose bundle must not carry the import message names. The
 * worker only answers the Options page.
 */
export interface BackupClient {
    createSnapshot: (selection: BackupSnapshotSelection, signal?: AbortSignal) => Promise<BackupSnapshotManifest>
    readSnapshotPage: (token: string, block: BackupSnapshotBlock, offset: number, signal?: AbortSignal) => Promise<BackupSnapshotPage>
    releaseSnapshot: (token: string) => Promise<void>
    importHistory(items: HistoryItemV1[]): Promise<HistoryImportResult>
    importVocabulary(items: VocabularyItemV1[]): Promise<VocabularyImportResult>
}

export function createBackupClient(send: (request: HistoryRequest | VocabularyRequest | BackupSnapshotRequest) => Promise<unknown>): BackupClient {
    const cancelled = (): RequestError => new RequestError({ code: 'CANCELLED', message: 'The backup export was cancelled.', retryable: false })
    const invalid = (): RequestError => new RequestError(backupExportError('backup-export-invalid'))
    const request = (message: BackupSnapshotRequest, expected: 'backup.snapshot.created' | 'backup.snapshot.page' | 'ok', signal?: AbortSignal): Promise<BackupSnapshotResponse> => {
        if (signal?.aborted) return Promise.reject(cancelled())
        return new Promise((resolve, reject) => {
            let settled = false
            const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
            const fail = (error: Error): void => { if (!settled) { settled = true; cleanup(); reject(error) } }
            const abort = (): void => fail(cancelled())
            const timer = setTimeout(() => fail(new RequestError(backupExportError('backup-export-failed'))), BACKUP_SNAPSHOT_MESSAGE_TIMEOUT_MS)
            signal?.addEventListener('abort', abort, { once: true })
            // Keep observing sendMessage even after timeout/abort: it cannot actually be withdrawn.
            void Promise.resolve().then(() => send(message)).then((raw) => {
                try {
                    if (settled) {
                        if (message.type === 'backup.snapshot.create') {
                            const late = backupSnapshotResponseSchema.safeParse(raw)
                            if (late.success && late.data.type === 'backup.snapshot.created') void release(late.data.payload.token).catch(() => undefined)
                        }
                        return
                    }
                    if (new TextEncoder().encode(JSON.stringify(raw)).byteLength > MAX_BACKUP_SNAPSHOT_PAGE_BYTES) throw invalid()
                    const parsed = backupSnapshotResponseSchema.safeParse(raw)
                    if (!parsed.success) throw invalid()
                    if (parsed.data.type === 'error') throw new RequestError(parsed.data.payload.error)
                    if (parsed.data.type !== expected) throw invalid()
                    settled = true
                    cleanup()
                    resolve(parsed.data)
                } catch (error) { fail(error instanceof RequestError ? error : invalid()) }
            }, () => fail(new RequestError(backupExportError('backup-export-failed'))))
        })
    }
    const release = async (token: string): Promise<void> => {
        await request({ version: 1, type: 'backup.snapshot.release', payload: { token } }, 'ok')
    }
    return {
        async createSnapshot(selection, signal) {
            const response = await request({ version: 1, type: 'backup.snapshot.create', payload: selection }, 'backup.snapshot.created', signal)
            if (response.type !== 'backup.snapshot.created') throw invalid()
            if (signal?.aborted) { void release(response.payload.token).catch(() => undefined); throw cancelled() }
            return response.payload
        },
        async readSnapshotPage(token, block, offset, signal) {
            const response = await request({ version: 1, type: 'backup.snapshot.page', payload: { token, block, offset } }, 'backup.snapshot.page', signal)
            if (response.type !== 'backup.snapshot.page') throw invalid()
            if (signal?.aborted) throw cancelled()
            return response.payload
        },
        releaseSnapshot: release,
        async importHistory(items) {
            const parsed = historyImportResponseSchema.safeParse(await send({ version: 1, type: 'history.import', payload: { items } }))
            if (!parsed.success) throw invalidResponse('The history service returned an invalid response.')
            if (parsed.data.type === 'error') throw new RequestError(parsed.data.payload.error)
            return parsed.data.payload
        },
        async importVocabulary(items) {
            const parsed = vocabularyImportResponseSchema.safeParse(await send({ version: 1, type: 'vocabulary.import', payload: { items } }))
            if (!parsed.success) throw invalidResponse('The vocabulary service returned an invalid response.')
            if (parsed.data.type === 'error') throw new RequestError(parsed.data.payload.error)
            return parsed.data.payload
        },
    }
}
