import type { StoredBackupReminder } from '@limid/contracts/backup-reminder'
import type { StorageAreaLike } from './chrome-settings-repository'

export type BackupReminderRecord = Omit<StoredBackupReminder, 'version'>

/** A damaged value reads as "nothing recorded": the reminder starts over and nothing else depends on it. */
export interface BackupReminderRepository {
    load(): Promise<BackupReminderRecord>
    save(record: BackupReminderRecord): Promise<void>
}

export function createChromeBackupReminderRepository(area: Pick<StorageAreaLike, 'get' | 'set'>, { reminderKey, schemas }: { reminderKey: string; schemas: { reminder: { safeParse(raw: unknown): { success: true; data: StoredBackupReminder } | { success: false } } } }): BackupReminderRepository {
    return {
        async load() {
            const parsed = schemas.reminder.safeParse((await area.get(reminderKey))[reminderKey])
            return parsed.success ? parsed.data : {}
        },
        save: (record) => area.set({ [reminderKey]: { ...record, version: 1 } }),
    }
}
