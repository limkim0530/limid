import type { BackupReminderRequest, BackupReminderResponse, BackupReminderState } from '@limid/contracts/backup-reminder'
import type { StoredSync } from '@limid/contracts/sync'
import { toPublicError, TranslationError } from '@limid/core'
import type { BackupReminderRecord, BackupReminderRepository } from '../platform/chrome/storage/chrome-backup-reminder-repository'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { CountedBlocks } from '../platform/chrome/storage/indexeddb-backup-changes'
import { silentDiagnostics, type DiagnosticLogger } from './diagnostics'
import type { BackupParts } from './backup-runtime-api'
import { isExtensionPage, type MessageSenderInfo } from './extension-page'

export const BACKUP_REMINDER_PERIOD_MS = 30 * 24 * 60 * 60_000
export const BACKUP_REMINDER_MIN_CHANGES = 20
/** How long a sync may keep failing before the side panel says so, and how long that can be put off. */
export const SYNC_NOTICE_PERIOD_MS = 24 * 60 * 60_000

export interface BackupReminderHandlerDeps {
    extensionId: string
    parts: Pick<BackupParts, 'schemas'>
    settings: Pick<SettingsRepository, 'load' | 'save'>
    repository: BackupReminderRepository
    /** The saved WebDAV connection with the outcome of its last run. */
    connection: () => Promise<StoredSync | undefined>
    countChanged: (since: number, counted: CountedBlocks) => Promise<number>
    now?: () => number
    log?: DiagnosticLogger
}

/** A conflict waits for the user; an error may pass by itself. */
function syncProblem({ results, error, failingSince, syncedAt }: StoredSync, time: number): BackupReminderState['sync'] {
    const failed = error !== undefined || Object.values(results).some((result) => result?.status === 'failed')
    const problem = results.settings?.status === 'conflict' ? 'conflict' as const : failed && failingSince !== undefined && time - failingSince >= SYNC_NOTICE_PERIOD_MS ? 'failed' as const : undefined
    return problem && { problem, ...(syncedAt === undefined ? {} : { syncedAt }) }
}

/**
 * Decides when the side panel suggests a backup or points to a sync problem, and remembers when a
 * backup was made. The side panel checks, postpones and turns it off, the settings page reads the
 * last backup and records a new one.
 */
export function createBackupReminderHandler({ extensionId, parts, settings, repository, connection, countChanged, now = Date.now, log = silentDiagnostics }: BackupReminderHandlerDeps) {
    const check = async (record: BackupReminderRecord, synced: StoredSync | undefined, time: number): Promise<BackupReminderState> => {
        const preferences = await settings.load()
        const { backedUpAt, snoozedUntil = 0 } = record
        const since = backedUpAt ?? record.startedAt
        const quiet: BackupReminderState = { due: false, changed: 0, ...(backedUpAt === undefined ? {} : { backedUpAt }) }
        if (since === undefined) {
            if (preferences.providers.length > 0) await repository.save({ ...record, startedAt: time })
            return quiet
        }
        if (preferences.backupReminder === false || time - since < BACKUP_REMINDER_PERIOD_MS || time < snoozedUntil) return quiet
        // What was synced lately has its copy.
        const recent = synced?.syncedAt !== undefined && time - synced.syncedAt < BACKUP_REMINDER_PERIOD_MS
        const counted = { history: !(recent && synced.blocks.history), vocabulary: !(recent && synced.blocks.vocabulary) }
        if (!counted.history && !counted.vocabulary) return quiet
        // Without any copy the settings alone are worth a backup, so the amount does not matter.
        if (backedUpAt === undefined && counted.history && counted.vocabulary) return { ...quiet, due: true }
        const changed = await countChanged(backedUpAt ?? 0, counted)
        return changed < BACKUP_REMINDER_MIN_CHANGES ? quiet : { ...quiet, due: true, changed }
    }
    const answer = async (request: BackupReminderRequest): Promise<BackupReminderState> => {
        const record = await repository.load(), time = now()
        if (request.type === 'backup.reminder.check') {
            const synced = await connection()
            const sync = synced && time >= (record.syncSnoozedUntil ?? 0) ? syncProblem(synced, time) : undefined
            return { ...await check(record, synced, time), ...(sync ? { sync } : {}) }
        }
        if (request.type === 'backup.reminder.stop') await settings.save({ ...await settings.load(), backupReminder: false })
        const { snoozedUntil: _previous, ...rest } = record
        const next = request.type === 'backup.reminder.record' ? { ...rest, backedUpAt: request.payload.at }
            : request.type === 'backup.reminder.snooze' ? { ...rest, snoozedUntil: time + BACKUP_REMINDER_PERIOD_MS }
                : request.type === 'backup.reminder.snooze-sync' ? { ...record, syncSnoozedUntil: time + SYNC_NOTICE_PERIOD_MS }
                    : undefined
        if (next) await repository.save(next)
        const { backedUpAt } = next ?? record
        return { due: false, changed: 0, ...(backedUpAt === undefined ? {} : { backedUpAt }) }
    }
    // Every request reads and may write the same record, so they run one after another.
    let tail: Promise<unknown> = Promise.resolve()
    return (raw: unknown, sender: MessageSenderInfo): Promise<BackupReminderResponse> | undefined => {
        const parsed = parts.schemas.reminderRequest.safeParse(raw)
        if (!parsed.success) return undefined
        const request = parsed.data
        const page = request.type === 'backup.reminder.record' || request.type === 'backup.reminder.status' ? 'options.html' : 'sidepanel.html'
        if (!isExtensionPage(sender, extensionId, page)) return undefined
        const reply = tail.then(async (): Promise<BackupReminderResponse> => {
            try {
                return { version: 1, type: 'backup.reminder.state', payload: await answer(request) }
            } catch (cause) {
                log({ event: 'backup.reminder-failed', detail: cause instanceof Error ? cause.name : 'unknown' })
                return { version: 1, type: 'error', payload: { error: toPublicError(new TranslationError('STORAGE_FAILED', 'The backup reminder could not be read or saved.', { cause })) } }
            }
        })
        tail = reply
        return reply
    }
}
