import { describe, expect, it, vi } from 'vitest'
import { createBackupReminderClient, createLastBackupClient } from './backup-reminder-client'
import type { StorageChangeEvents } from './storage-changes'

const state = (payload: object) => ({ version: 1, type: 'backup.reminder.state', payload })
function storageEvents() {
    const listeners = new Set<Parameters<StorageChangeEvents['addListener']>[0]>()
    const events: StorageChangeEvents = { addListener: (listener) => { listeners.add(listener) }, removeListener: (listener) => { listeners.delete(listener) } }
    return { events, listeners, emit: (changes: Record<string, unknown>, area = 'local') => { for (const listener of listeners) listener(changes, area) } }
}

describe('backup reminder clients', () => {
    it('sends the page requests and unwraps their answers', async () => {
        const send = vi.fn(async (_request: unknown): Promise<unknown> => state({ due: true, changed: 21, backedUpAt: 7 }))
        const { events } = storageEvents()
        const panel = createBackupReminderClient(send, events), settings = createLastBackupClient(send, events)
        expect(await panel.check()).toEqual({ due: true, changed: 21, backedUpAt: 7 })
        await panel.snooze()
        await panel.snoozeSync()
        await panel.stop()
        expect(await settings.load()).toBe(7)
        await settings.record(9)
        expect(send.mock.calls.map(([request]) => request)).toEqual([
            { version: 1, type: 'backup.reminder.check' }, { version: 1, type: 'backup.reminder.snooze' }, { version: 1, type: 'backup.reminder.snooze-sync' }, { version: 1, type: 'backup.reminder.stop' },
            { version: 1, type: 'backup.reminder.status' }, { version: 1, type: 'backup.reminder.record', payload: { at: 9 } },
        ])
    })

    it('rejects a public error and an unanswered request', async () => {
        const { events } = storageEvents()
        await expect(createBackupReminderClient(async () => ({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', message: 'no', retryable: true } } }), events).check()).rejects.toMatchObject({ error: { code: 'STORAGE_FAILED' } })
        await expect(createLastBackupClient(async () => undefined, events).record(1)).rejects.toThrow()
    })

    it('follows its own local keys until it is stopped', () => {
        const { events, listeners, emit } = storageEvents(), panel = vi.fn(), settings = vi.fn(), send = async () => state({ due: false, changed: 0 })
        const stops = [createBackupReminderClient(send, events).subscribe(panel), createLastBackupClient(send, events).subscribe(settings)]
        emit({ backupReminder: {} })
        emit({ settings: {} })
        emit({ sync: {} })
        emit({ quickCardPosition: {} })
        emit({ backupReminder: {} }, 'session')
        expect([panel.mock.calls.length, settings.mock.calls.length]).toEqual([3, 1])
        for (const stop of stops) stop()
        expect(listeners.size).toBe(0)
    })
})
