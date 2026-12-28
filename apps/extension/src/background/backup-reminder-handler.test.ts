import { BACKUP_REMINDER_STORAGE_KEY, type BackupReminderRequest } from '@limid/contracts/backup-reminder'
import type { Settings } from '@limid/contracts'
import type { StoredSync } from '@limid/contracts/sync'
import { describe, expect, it, vi } from 'vitest'
import { createChromeBackupReminderRepository } from '../platform/chrome/storage/chrome-backup-reminder-repository'
import { fakeStorageArea, TEST_SETTINGS } from '../test-utils/fakes'
import { BACKUP_REMINDER_MIN_CHANGES, BACKUP_REMINDER_PERIOD_MS, createBackupReminderHandler, SYNC_NOTICE_PERIOD_MS } from './backup-reminder-handler'
import type { DiagnosticEvent } from './diagnostics'
import { BACKUP_PARTS } from './load-backup-runtime'

const NOW = 1_800_000_000_000
const PERIOD = BACKUP_REMINDER_PERIOD_MS
const sidepanel = { id: 'ext', url: 'chrome-extension://ext/sidepanel.html' }
const options = { id: 'ext', url: 'chrome-extension://ext/options.html', tab: { id: 1, windowId: 1 } }

function setup({ record, settings = TEST_SETTINGS, changed = 0, synced }: { record?: unknown; settings?: Settings; changed?: number; synced?: StoredSync } = {}) {
    const area = fakeStorageArea(record === undefined ? {} : { [BACKUP_REMINDER_STORAGE_KEY]: record })
    const events: DiagnosticEvent[] = []
    const clock = { now: NOW }
    const countChanged = vi.fn(async (_since: number, _counted: { history: boolean; vocabulary: boolean }) => changed)
    const cloud = { synced }
    const preferences = { value: settings, load: async () => preferences.value, save: vi.fn(async (next: Settings) => { preferences.value = next }) }
    const handler = createBackupReminderHandler({ extensionId: 'ext', parts: BACKUP_PARTS, settings: preferences, repository: createChromeBackupReminderRepository(area, BACKUP_PARTS), connection: async () => cloud.synced, countChanged, now: () => clock.now, log: event => events.push(event) })
    const ask = async (type: 'check' | 'snooze' | 'snooze-sync' | 'stop' | 'status') => {
        const response = await handler({ version: 1, type: `backup.reminder.${type}` }, type === 'status' ? options : sidepanel)
        if (response?.type !== 'backup.reminder.state') throw new Error('no state')
        return response.payload
    }
    const recordBackup = (at: number) => handler({ version: 1, type: 'backup.reminder.record', payload: { at } }, options)
    return { area, clock, cloud, preferences, countChanged, events, handler, ask, recordBackup, stored: () => area.data[BACKUP_REMINDER_STORAGE_KEY] }
}

describe('createBackupReminderHandler', () => {
    it('needs both 30 days and 20 changes since the last backup, and reads no database before the days have passed', async () => {
        const early = setup({ record: { version: 1, backedUpAt: NOW - PERIOD + 1 }, changed: 500 })
        expect(await early.ask('check')).toEqual({ due: false, changed: 0, backedUpAt: NOW - PERIOD + 1 })
        expect(early.countChanged).not.toHaveBeenCalled()

        const few = setup({ record: { version: 1, backedUpAt: NOW - PERIOD }, changed: BACKUP_REMINDER_MIN_CHANGES - 1 })
        expect(await few.ask('check')).toEqual({ due: false, changed: 0, backedUpAt: NOW - PERIOD })
        expect(few.countChanged).toHaveBeenCalledExactlyOnceWith(NOW - PERIOD, { history: true, vocabulary: true })

        const enough = setup({ record: { version: 1, backedUpAt: NOW - PERIOD }, changed: BACKUP_REMINDER_MIN_CHANGES })
        expect(await enough.ask('check')).toEqual({ due: true, changed: 20, backedUpAt: NOW - PERIOD })
    })

    it('starts counting the use on the first check with a provider, then reminds a user without any backup after 30 days', async () => {
        const empty = setup({ settings: { ...TEST_SETTINGS, providers: [] } })
        expect(await empty.ask('check')).toEqual({ due: false, changed: 0 })
        expect(empty.stored()).toBeUndefined()

        const { ask, clock, countChanged, stored } = setup()
        expect(await ask('check')).toEqual({ due: false, changed: 0 })
        expect(stored()).toEqual({ version: 1, startedAt: NOW })
        clock.now = NOW + PERIOD - 1
        expect(await ask('check')).toEqual({ due: false, changed: 0 })
        clock.now = NOW + PERIOD
        expect(await ask('check')).toEqual({ due: true, changed: 0 })
        expect(stored()).toEqual({ version: 1, startedAt: NOW })
        expect(countChanged).not.toHaveBeenCalled()
    })

    it('postpones for 30 days, and a new backup ends the postponement', async () => {
        const { ask, clock, recordBackup, stored } = setup({ record: { version: 1, startedAt: 1, backedUpAt: NOW - PERIOD }, changed: 40 })
        expect(await ask('snooze')).toEqual({ due: false, changed: 0, backedUpAt: NOW - PERIOD })
        expect(stored()).toEqual({ version: 1, startedAt: 1, backedUpAt: NOW - PERIOD, snoozedUntil: NOW + PERIOD })
        clock.now = NOW + PERIOD - 1
        expect((await ask('check')).due).toBe(false)
        clock.now = NOW + PERIOD
        expect((await ask('check')).due).toBe(true)
        await recordBackup(NOW + PERIOD)
        expect(stored()).toEqual({ version: 1, startedAt: 1, backedUpAt: NOW + PERIOD })
        expect((await ask('check')).due).toBe(false)
        expect(await ask('status')).toEqual({ due: false, changed: 0, backedUpAt: NOW + PERIOD })
    })

    it('stays quiet while the switch is off, after the clock went back, and starts over from a damaged record', async () => {
        const off = setup({ record: { version: 1, backedUpAt: 1 }, changed: 40, settings: { ...TEST_SETTINGS, backupReminder: false } })
        expect((await off.ask('check')).due).toBe(false)
        expect(off.countChanged).not.toHaveBeenCalled()
        // Use is still counted from the first check, so switching it on later does not restart the 30 days.
        const offFirst = setup({ settings: { ...TEST_SETTINGS, backupReminder: false } })
        await offFirst.ask('check')
        expect(offFirst.stored()).toEqual({ version: 1, startedAt: NOW })

        const future = setup({ record: { version: 1, backedUpAt: NOW + PERIOD }, changed: 40 })
        expect((await future.ask('check')).due).toBe(false)

        const damaged = setup({ record: { version: 1, backedUpAt: 'x' }, changed: 40 })
        expect(await damaged.ask('check')).toEqual({ due: false, changed: 0 })
        expect(damaged.stored()).toEqual({ version: 1, startedAt: NOW })
    })

    it('turns off for good, like the switch in the settings', async () => {
        const record = { version: 1, startedAt: 1, backedUpAt: NOW - PERIOD }
        const { ask, preferences, stored } = setup({ record, changed: 40 })
        expect((await ask('check')).due).toBe(true)
        expect(await ask('stop')).toEqual({ due: false, changed: 0, backedUpAt: NOW - PERIOD })
        expect(preferences.save).toHaveBeenCalledExactlyOnceWith({ ...TEST_SETTINGS, backupReminder: false })
        expect((await ask('check')).due).toBe(false)
        expect(stored()).toEqual(record)
    })

    it('answers each request only for its own page', () => {
        const { handler } = setup()
        const record: BackupReminderRequest = { version: 1, type: 'backup.reminder.record', payload: { at: 1 } }
        for (const type of ['check', 'snooze', 'snooze-sync', 'stop']) expect(handler({ version: 1, type: `backup.reminder.${type}` }, options)).toBeUndefined()
        for (const message of [{ version: 1, type: 'backup.reminder.status' }, record]) expect(handler(message, sidepanel)).toBeUndefined()
        for (const sender of [{ id: 'other', url: sidepanel.url }, { id: 'ext', url: 'https://example.com/', tab: { id: 1, windowId: 1 } }, { id: 'ext' }]) {
            expect(handler({ version: 1, type: 'backup.reminder.check' }, sender)).toBeUndefined()
            expect(handler(record, sender)).toBeUndefined()
        }
        expect(handler({ version: 1, type: 'backup.reminder.check', payload: {} }, sidepanel)).toBeUndefined()
        expect(handler({ version: 1, type: 'history.count' }, sidepanel)).toBeUndefined()
    })

    describe('with a sync', () => {
        const all = { settings: true, vocabulary: true, history: true }
        const failed = { status: 'failed' as const, error: { code: 'STORAGE_FAILED' as const, message: 'x', retryable: true, reason: 'sync-local' } }
        const sync = (extra: Partial<StoredSync> = {}): StoredSync => ({ version: 1, url: 'https://cloud.example/dav', username: 'user', password: 'secret', blocks: all, results: {}, syncedAt: NOW - 1000, ...extra })
        const overdue = { version: 1, backedUpAt: NOW - PERIOD }

        it('counts only what was not synced within 30 days', async () => {
            const everything = setup({ record: overdue, changed: 40, synced: sync() })
            expect((await everything.ask('check')).due).toBe(false)
            expect(everything.countChanged).not.toHaveBeenCalled()

            const words = setup({ record: overdue, changed: 40, synced: sync({ blocks: { ...all, history: false } }) })
            expect(await words.ask('check')).toEqual({ due: true, changed: 40, backedUpAt: NOW - PERIOD })
            expect(words.countChanged).toHaveBeenCalledExactlyOnceWith(NOW - PERIOD, { history: true, vocabulary: false })

            for (const syncedAt of [NOW - PERIOD, undefined]) {
                const { syncedAt: _syncedAt, ...rest } = sync()
                const old = setup({ record: overdue, changed: 40, synced: { ...rest, ...(syncedAt === undefined ? {} : { syncedAt }) } })
                expect((await old.ask('check')).due).toBe(true)
                expect(old.countChanged).toHaveBeenCalledExactlyOnceWith(NOW - PERIOD, { history: true, vocabulary: true })
            }
        })

        it('needs 20 uncovered entries when only a part is synced and there has never been a backup', async () => {
            const record = { version: 1, startedAt: NOW - PERIOD }
            const few = setup({ record, changed: 19, synced: sync({ blocks: { ...all, history: false } }) })
            expect((await few.ask('check')).due).toBe(false)
            const enough = setup({ record, changed: 20, synced: sync({ blocks: { ...all, history: false } }) })
            expect(await enough.ask('check')).toEqual({ due: true, changed: 20 })
            expect(enough.countChanged).toHaveBeenCalledExactlyOnceWith(0, { history: true, vocabulary: false })
            const settingsOnly = setup({ record, synced: sync({ blocks: { settings: true, vocabulary: false, history: false } }) })
            expect(await settingsOnly.ask('check')).toEqual({ due: true, changed: 0 })
        })

        it('names a conflict at once and an error after a day, without anything of the connection', async () => {
            const conflict = { settings: { status: 'conflict' as const, parts: ['history'], first: false } }
            const { ask, cloud } = setup({ synced: sync({ results: conflict }) })
            expect(await ask('check')).toEqual({ due: false, changed: 0, sync: { problem: 'conflict', syncedAt: NOW - 1000 } })
            cloud.synced = sync({ results: { vocabulary: failed }, failingSince: NOW - SYNC_NOTICE_PERIOD_MS + 1 })
            expect(await ask('check')).toEqual({ due: false, changed: 0 })
            cloud.synced = sync({ results: { vocabulary: failed }, failingSince: NOW - SYNC_NOTICE_PERIOD_MS })
            expect((await ask('check')).sync).toEqual({ problem: 'failed', syncedAt: NOW - 1000 })
            const { syncedAt: _syncedAt, ...never } = sync({ error: failed.error, failingSince: 1 })
            cloud.synced = never
            expect((await ask('check')).sync).toEqual({ problem: 'failed' })
            // The block that failed was turned off.
            cloud.synced = sync({ failingSince: 1 })
            expect(await ask('check')).toEqual({ due: false, changed: 0 })
        })

        it('puts the two notices off separately', async () => {
            const { ask, clock, stored } = setup({ record: overdue, changed: 40, synced: { ...sync({ error: failed.error, failingSince: 1 }), syncedAt: 1 } })
            const backup = { due: true, changed: 40, backedUpAt: NOW - PERIOD }
            expect(await ask('check')).toEqual({ ...backup, sync: { problem: 'failed', syncedAt: 1 } })
            await ask('snooze-sync')
            expect(stored()).toEqual({ ...overdue, syncSnoozedUntil: NOW + SYNC_NOTICE_PERIOD_MS })
            expect(await ask('check')).toEqual(backup)
            await ask('snooze')
            expect(stored()).toEqual({ ...overdue, snoozedUntil: NOW + PERIOD, syncSnoozedUntil: NOW + SYNC_NOTICE_PERIOD_MS })
            expect((await ask('check')).due).toBe(false)
            clock.now = NOW + SYNC_NOTICE_PERIOD_MS
            expect(await ask('check')).toEqual({ due: false, changed: 0, backedUpAt: NOW - PERIOD, sync: { problem: 'failed', syncedAt: 1 } })
        })

        it('reports sync problems with the backup reminder switched off', async () => {
            const { ask } = setup({ settings: { ...TEST_SETTINGS, backupReminder: false }, synced: sync({ error: failed.error, failingSince: 1 }) })
            expect((await ask('check')).sync?.problem).toBe('failed')
        })
    })

    it('runs concurrent requests one after another, so none of them overwrites another record', async () => {
        const { ask, recordBackup, stored } = setup()
        await Promise.all([ask('check'), recordBackup(NOW), ask('snooze'), ask('check')])
        expect(stored()).toEqual({ version: 1, startedAt: NOW, backedUpAt: NOW, snoozedUntil: NOW + PERIOD })
    })

    it('reports a failed count as a public error and keeps answering', async () => {
        const { ask, countChanged, events, handler } = setup({ record: { version: 1, backedUpAt: 1 }, changed: 40 })
        countChanged.mockRejectedValueOnce(new TypeError('secret path'))
        const response = await handler({ version: 1, type: 'backup.reminder.check' }, sidepanel)
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED' } } })
        expect(JSON.stringify(response)).not.toContain('secret path')
        expect(events).toEqual([{ event: 'backup.reminder-failed', detail: 'TypeError' }])
        expect((await ask('check')).due).toBe(true)
    })
})
