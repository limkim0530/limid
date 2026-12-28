import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'

/**
 * When the side panel suggests a backup or says that the sync needs attention.
 * The record lives in `storage.local` under its own key; only the worker writes
 * it. It is not part of a backup, and resetting the settings leaves it alone.
 */
export const BACKUP_REMINDER_STORAGE_KEY = 'backupReminder' as const

const time = z.int().check(z.nonnegative())
export const storedBackupReminderSchema = z.object({
    version: z.literal(1),
    /** First check with a configured provider; counts as the start until there is a backup. */
    startedAt: z.optional(time),
    backedUpAt: z.optional(time),
    snoozedUntil: z.optional(time),
    syncSnoozedUntil: z.optional(time),
})
export type StoredBackupReminder = z.infer<typeof storedBackupReminderSchema>

export const backupReminderRequestSchema = z.discriminatedUnion('type', [
    z.strictObject({ version: z.literal(1), type: z.literal('backup.reminder.check') }),
    z.strictObject({ version: z.literal(1), type: z.literal('backup.reminder.snooze') }),
    z.strictObject({ version: z.literal(1), type: z.literal('backup.reminder.snooze-sync') }),
    /** Turns the reminder off in the settings, like the switch there. */
    z.strictObject({ version: z.literal(1), type: z.literal('backup.reminder.stop') }),
    z.strictObject({ version: z.literal(1), type: z.literal('backup.reminder.status') }),
    z.strictObject({ version: z.literal(1), type: z.literal('backup.reminder.record'), payload: z.strictObject({ at: time }) }),
])
export type BackupReminderRequest = z.infer<typeof backupReminderRequestSchema>

export const backupReminderStateSchema = z.strictObject({
    due: z.boolean(),
    /** Saved words and starred history entries changed since the last backup and not synced either; counted only when a reminder is due. */
    changed: z.int().check(z.nonnegative()),
    backedUpAt: z.optional(time),
    /** Shown first; `syncedAt` is the last complete sync. */
    sync: z.optional(z.strictObject({ problem: z.enum(['conflict', 'failed']), syncedAt: z.optional(time) })),
})
export type BackupReminderState = z.infer<typeof backupReminderStateSchema>

export const backupReminderResponseSchema = z.discriminatedUnion('type', [
    z.strictObject({ version: z.literal(1), type: z.literal('backup.reminder.state'), payload: backupReminderStateSchema }),
    z.strictObject({ version: z.literal(1), type: z.literal('error'), payload: z.strictObject({ error: publicErrorSchema }) }),
])
export type BackupReminderResponse = z.infer<typeof backupReminderResponseSchema>
