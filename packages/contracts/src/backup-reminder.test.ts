import { describe, expect, it } from 'vitest'
import { backupReminderRequestSchema, backupReminderResponseSchema, storedBackupReminderSchema } from './backup-reminder'
import { DEFAULT_SETTINGS, settingsSchema } from './settings-schema'

describe('backup reminder contract', () => {
    it('stores optional whole millisecond times under version 1', () => {
        for (const record of [{ version: 1 }, { version: 1, startedAt: 0 }, { version: 1, startedAt: 1, backedUpAt: 2, snoozedUntil: 3, syncSnoozedUntil: 4 }]) expect(storedBackupReminderSchema.parse(record)).toEqual(record)
        for (const record of [undefined, null, {}, { version: 2 }, { version: 1, backedUpAt: -1 }, { version: 1, backedUpAt: 1.5 }, { version: 1, snoozedUntil: '3' }]) {
            expect(storedBackupReminderSchema.safeParse(record).success, JSON.stringify(record)).toBe(false)
        }
    })

    it('accepts the five requests and only one of them carries a time', () => {
        for (const type of ['check', 'snooze', 'snooze-sync', 'status']) {
            expect(backupReminderRequestSchema.safeParse({ version: 1, type: `backup.reminder.${type}` }).success).toBe(true)
            expect(backupReminderRequestSchema.safeParse({ version: 1, type: `backup.reminder.${type}`, payload: { at: 1 } }).success).toBe(false)
        }
        expect(backupReminderRequestSchema.safeParse({ version: 1, type: 'backup.reminder.record', payload: { at: 5 } }).success).toBe(true)
        for (const payload of [undefined, {}, { at: -1 }, { at: 1, extra: true }]) expect(backupReminderRequestSchema.safeParse({ version: 1, type: 'backup.reminder.record', payload }).success).toBe(false)
    })

    it('answers with a state or a public error', () => {
        expect(backupReminderResponseSchema.safeParse({ version: 1, type: 'backup.reminder.state', payload: { due: true, changed: 20, backedUpAt: 4 } }).success).toBe(true)
        expect(backupReminderResponseSchema.safeParse({ version: 1, type: 'backup.reminder.state', payload: { due: true } }).success).toBe(false)
        for (const [sync, valid] of [[{ problem: 'conflict' }, true], [{ problem: 'failed', syncedAt: 1 }, true], [{ problem: 'slow' }, false], [{ problem: 'failed', url: 'https://cloud.example' }, false]] as const) {
            expect(backupReminderResponseSchema.safeParse({ version: 1, type: 'backup.reminder.state', payload: { due: false, changed: 0, sync } }).success).toBe(valid)
        }
        expect(backupReminderResponseSchema.safeParse({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', message: 'no', retryable: true } } }).success).toBe(true)
    })

    it('keeps the switch as an optional field that only says "off"', () => {
        expect(DEFAULT_SETTINGS).not.toHaveProperty('backupReminder')
        expect(settingsSchema.parse({ ...DEFAULT_SETTINGS, backupReminder: false }).backupReminder).toBe(false)
        for (const backupReminder of [true, null, 'off']) expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, backupReminder }).success).toBe(false)
    })
})
