import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup-limits'
import type { BackupSnapshotBlock, BackupSnapshotSelection } from '@limid/contracts/backup-snapshot'
import { backupExportError, type BackupExportProblem } from '@limid/contracts/backup-snapshot-limits'
import { TranslationError } from '@limid/core'
import { HISTORY_STORE, VOCABULARY_STORE, type DatabaseConnection } from './indexeddb-database'

export interface SnapshotRow {
    readonly id: string
    readonly updatedAt: number
    readonly json: string
    readonly byteLength: number
}
export interface BackupSnapshotRows {
    readonly history?: readonly SnapshotRow[]
    readonly vocabulary?: readonly SnapshotRow[]
}
/** Validates a stored row and returns only its public fields. */
export interface SnapshotRowRules {
    readRow: Record<BackupSnapshotBlock, (raw: unknown) => { id: string; updatedAt: number; dedupeKey: string }>
    limits: Record<BackupSnapshotBlock, number>
}
export interface BackupSnapshotReader {
    capture(selection: BackupSnapshotSelection, signal?: AbortSignal): Promise<BackupSnapshotRows>
}

export function snapshotFailure(reason: BackupExportProblem): TranslationError {
    const error = backupExportError(reason)
    return new TranslationError(error.code, error.message, { reason, retryable: error.retryable })
}

/** One completed readonly transaction, using primary keys so damaged indexes cannot silently omit rows. */
export function createIndexedDbBackupSnapshotReader(connection: DatabaseConnection, { readRow, limits }: SnapshotRowRules): BackupSnapshotReader {
    return {
        async capture(selection, signal) {
            if (signal?.aborted) throw snapshotFailure('backup-export-failed')
            const db = await connection.open()
            // A cancelled open cannot be withdrawn; never start a late transaction or close the shared connection.
            if (signal?.aborted) throw snapshotFailure('backup-export-failed')
            const blocks = (['history', 'vocabulary'] as const).filter((block) => selection[block])
            if (!blocks.length) throw snapshotFailure('backup-export-invalid')
            return new Promise<BackupSnapshotRows>((resolve, reject) => {
                const transaction = db.transaction(blocks.map((block) => block === 'history' ? HISTORY_STORE : VOCABULARY_STORE), 'readonly')
                const rows: Partial<Record<BackupSnapshotBlock, SnapshotRow[]>> = {}
                const counts: Partial<Record<BackupSnapshotBlock, number>> = {}
                const ended = new Set<BackupSnapshotBlock>()
                const encoder = new TextEncoder()
                // Include the brackets of every selected compact array; commas are charged per row.
                let bytes = blocks.length * 2
                let failure: TranslationError | undefined
                const abort = (reason: BackupExportProblem): void => {
                    failure ??= snapshotFailure(reason)
                    try { transaction.abort() } catch { /* already completed or aborted */ }
                }
                const onAbort = (): void => abort('backup-export-failed')
                const cleanup = (): void => signal?.removeEventListener('abort', onAbort)
                transaction.onerror = (event) => {
                    // An aborted request error must not reach DatabaseConnection's shared db.onerror/close handler.
                    event.stopPropagation()
                    failure ??= snapshotFailure('backup-export-failed')
                }
                transaction.onabort = () => { cleanup(); reject(failure ?? snapshotFailure('backup-export-failed')) }
                transaction.oncomplete = () => {
                    cleanup()
                    if (failure || signal?.aborted || blocks.some((block) => !ended.has(block) || rows[block]?.length !== counts[block])) {
                        reject(failure ?? snapshotFailure('backup-export-invalid'))
                        return
                    }
                    const result: Partial<Record<BackupSnapshotBlock, readonly SnapshotRow[]>> = {}
                    for (const block of blocks) {
                        const values = rows[block] ?? []
                        values.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
                        result[block] = Object.freeze(values)
                    }
                    resolve(Object.freeze(result))
                }
                signal?.addEventListener('abort', onAbort, { once: true })
                // All count and cursor requests are issued synchronously before the first callback/await.
                const enqueue = (block: BackupSnapshotBlock): void => {
                    const store = transaction.objectStore(block === 'history' ? HISTORY_STORE : VOCABULARY_STORE)
                    const values: SnapshotRow[] = []
                    rows[block] = values
                    const count = store.count()
                    count.onerror = () => abort('backup-export-failed')
                    count.onsuccess = () => {
                        counts[block] = count.result
                        if (count.result > limits[block]) abort('backup-too-large')
                    }
                    const keys = new Set<string>()
                    const ids = new Set<string>()
                    const request = store.openCursor()
                    request.onerror = () => abort('backup-export-failed')
                    request.onsuccess = () => {
                        if (failure) return
                        const cursor = request.result
                        if (!cursor) { ended.add(block); return }
                        try {
                            const item = readRow[block](cursor.value)
                            if (cursor.primaryKey !== item.id || ids.has(item.id) || keys.has(item.dedupeKey)) {
                                abort('backup-export-invalid')
                                return
                            }
                            const json = JSON.stringify(item)
                            const byteLength = encoder.encode(json).byteLength
                            bytes += byteLength + (values.length ? 1 : 0)
                            if (bytes > MAX_BACKUP_FILE_BYTES) { abort('backup-too-large'); return }
                            ids.add(item.id)
                            keys.add(item.dedupeKey)
                            values.push(Object.freeze({ id: item.id, updatedAt: item.updatedAt, json, byteLength }))
                            cursor.continue()
                        } catch {
                            abort('backup-export-invalid')
                        }
                    }
                }
                try { for (const block of blocks) enqueue(block) } catch { abort('backup-export-failed') }
                if (signal?.aborted) onAbort()
            })
        },
    }
}
