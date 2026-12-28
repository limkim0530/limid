import type { PublicError } from './errors'

/** Limits and failures of the backup export; importing them never brings in a schema, so the worker's on-demand script can. */
export const MAX_BACKUP_SNAPSHOT_PAGE_ITEMS = 100
export const MAX_BACKUP_SNAPSHOT_PAGE_BYTES = 4 * 1024 * 1024
export const BACKUP_SNAPSHOT_CAPTURE_TIMEOUT_MS = 30_000
export const BACKUP_SNAPSHOT_MESSAGE_TIMEOUT_MS = 30_000
export const BACKUP_SNAPSHOT_IDLE_MS = 60_000
export const BACKUP_SNAPSHOT_MAX_AGE_MS = 5 * 60_000

export const BACKUP_EXPORT_PROBLEMS = ['backup-too-large', 'backup-export-busy', 'backup-export-expired', 'backup-export-invalid', 'backup-export-failed'] as const
export type BackupExportProblem = (typeof BACKUP_EXPORT_PROBLEMS)[number]
const messages: Record<BackupExportProblem, string> = {
    'backup-too-large': 'The selected backup exceeds the data or 64 MiB file limit. Deselect some blocks and try again.',
    'backup-export-busy': 'Another backup export is still running. Wait for it to finish and try again.',
    'backup-export-expired': 'The backup read was interrupted. Export the backup again.',
    'backup-export-invalid': 'The backup data could not be verified. No backup was generated; your stored data is unchanged.',
    'backup-export-failed': 'Could not read or prepare the backup. Export the backup again.',
}
export function backupExportError(reason: BackupExportProblem): PublicError {
    return { code: reason === 'backup-too-large' ? 'CONFIG_INVALID' : 'STORAGE_FAILED', message: messages[reason], reason,
        retryable: reason !== 'backup-too-large' && reason !== 'backup-export-invalid' }
}
