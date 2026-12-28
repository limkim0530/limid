import { BACKUP_REMINDER_STORAGE_KEY, backupReminderResponseSchema, type BackupReminderRequest, type BackupReminderState } from '@limid/contracts/backup-reminder'
import { invalidResponse, RequestError } from './request-error'
import { observeLocalKeys, type StorageChangeEvents } from './storage-changes'

/** Side panel: asks what to point out, postpones it or turns it off. */
export interface BackupReminderClient {
    check: () => Promise<BackupReminderState>
    snooze: () => Promise<void>
    snoozeSync: () => Promise<void>
    /** Turns the backup reminder off for good; the settings page can turn it on again. */
    stop: () => Promise<void>
    /** Fires when a backup, a postponement, a sync or a settings change may have changed the answer. */
    subscribe: (listener: () => void) => () => void
}

/** Settings page: reads and records the time of the last backup. */
export interface LastBackupClient {
    load: () => Promise<number | undefined>
    record: (at: number) => Promise<void>
    subscribe: (listener: () => void) => () => void
}

type Send = (request: BackupReminderRequest) => Promise<unknown>

async function call(send: Send, request: BackupReminderRequest): Promise<BackupReminderState> {
    const parsed = backupReminderResponseSchema.safeParse(await send(request))
    if (!parsed.success) throw invalidResponse('The backup reminder returned an invalid response.')
    if (parsed.data.type === 'error') throw new RequestError(parsed.data.payload.error)
    return parsed.data.payload
}

export function createBackupReminderClient(send: Send, events?: StorageChangeEvents): BackupReminderClient {
    return {
        check: () => call(send, { version: 1, type: 'backup.reminder.check' }),
        async snooze() { await call(send, { version: 1, type: 'backup.reminder.snooze' }) },
        async snoozeSync() { await call(send, { version: 1, type: 'backup.reminder.snooze-sync' }) },
        async stop() { await call(send, { version: 1, type: 'backup.reminder.stop' }) },
        subscribe: (listener) => observeLocalKeys([BACKUP_REMINDER_STORAGE_KEY, 'settings', 'sync'], listener, events),
    }
}

export function createLastBackupClient(send: Send, events?: StorageChangeEvents): LastBackupClient {
    return {
        load: async () => (await call(send, { version: 1, type: 'backup.reminder.status' })).backedUpAt,
        async record(at) { await call(send, { version: 1, type: 'backup.reminder.record', payload: { at } }) },
        subscribe: (listener) => observeLocalKeys([BACKUP_REMINDER_STORAGE_KEY], listener, events),
    }
}
