import type { HistoryItemV1, VocabularyItemV1 } from '@limid/contracts'
import type { BackupReminderRequest, BackupReminderResponse, StoredBackupReminder } from '@limid/contracts/backup-reminder'
import type { BackupSnapshotPage, BackupSnapshotRequest, BackupSnapshotResponse } from '@limid/contracts/backup-snapshot'
import type { StoredSync } from '@limid/contracts/sync'
import type { SettingsRepository, StorageAreaLike } from '../platform/chrome/storage/chrome-settings-repository'
import type { DatabaseConnection } from '../platform/chrome/storage/indexeddb-database'
import type { DiagnosticLogger } from './diagnostics'
import type { MessageSenderInfo } from './extension-page'
import type { Schema } from './on-demand-script'

export const BACKUP_RUNTIME_KEY = '_backup'

/** What the worker has anyway and the script would otherwise carry a second time. */
export interface BackupParts {
    schemas: { snapshotRequest: Schema<BackupSnapshotRequest>; snapshotPage: Schema<BackupSnapshotPage>; reminderRequest: Schema<BackupReminderRequest>; reminder: Schema<StoredBackupReminder>; sync: Schema<StoredSync> }
    readRow: { history: (raw: unknown) => HistoryItemV1; vocabulary: (raw: unknown) => VocabularyItemV1 }
    limits: { history: number; vocabulary: number }
    reminderKey: string
    syncKey: string
}
export interface BackupRuntimeDeps {
    extensionId: string
    area: Pick<StorageAreaLike, 'get' | 'set'>
    settings: Pick<SettingsRepository, 'load' | 'save'>
    database: DatabaseConnection
    log: DiagnosticLogger
}
export type BackupRuntime = (raw: unknown, sender: MessageSenderInfo) => Promise<BackupSnapshotResponse | BackupReminderResponse> | undefined
export type CreateBackupRuntime = (deps: BackupRuntimeDeps, parts: BackupParts) => BackupRuntime
