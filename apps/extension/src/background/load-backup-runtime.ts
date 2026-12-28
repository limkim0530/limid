import { HISTORY_MAX_ITEMS, MAX_VOCABULARY_ITEMS, vocabularyItemV1Schema } from '@limid/contracts'
import { BACKUP_REMINDER_STORAGE_KEY, backupReminderRequestSchema, storedBackupReminderSchema } from '@limid/contracts/backup-reminder'
import { backupSnapshotPageSchema, backupSnapshotRequestSchema } from '@limid/contracts/backup-snapshot'
import { storedSyncSchema, SYNC_STORAGE_KEY } from '@limid/contracts/sync'
import { readStoredHistoryItem } from '../platform/chrome/storage/stored-history-item'
import { BACKUP_RUNTIME_KEY, type BackupParts, type BackupRuntime, type BackupRuntimeDeps, type CreateBackupRuntime } from './backup-runtime-api'
import { onDemandScript } from './on-demand-script'

const script = onDemandScript('backup-runtime.js', BACKUP_RUNTIME_KEY)
export const prepareBackupRuntime = script.prepare

export const BACKUP_PARTS: BackupParts = {
    schemas: { snapshotRequest: backupSnapshotRequestSchema, snapshotPage: backupSnapshotPageSchema, reminderRequest: backupReminderRequestSchema, reminder: storedBackupReminderSchema, sync: storedSyncSchema },
    readRow: { history: readStoredHistoryItem, vocabulary: (raw) => vocabularyItemV1Schema.parse(raw) },
    limits: { history: HISTORY_MAX_ITEMS, vocabulary: MAX_VOCABULARY_ITEMS },
    reminderKey: BACKUP_REMINDER_STORAGE_KEY,
    syncKey: SYNC_STORAGE_KEY,
}

/** Loads the script for its own messages only; who may send them is decided there. */
export function createBackupGate(deps: BackupRuntimeDeps): BackupRuntime {
    let runtime: BackupRuntime | undefined
    return (raw, sender) => {
        const type = typeof raw === 'object' && raw !== null && 'type' in raw ? raw.type : undefined
        if (typeof type !== 'string' || !/^backup\.(snapshot|reminder)\./.test(type)) return undefined
        try {
            return (runtime ??= (script.load() as CreateBackupRuntime)(deps, BACKUP_PARTS))(raw, sender)
        } catch (error) {
            // Answered like any other failed request.
            return Promise.reject(error instanceof Error ? error : new Error('The backup script failed'))
        }
    }
}
