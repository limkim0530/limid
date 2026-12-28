import { SETTINGS_STORAGE_KEY } from '@limid/contracts'
import { BACKUP_REMINDER_STORAGE_KEY } from '@limid/contracts/backup-reminder'
import { describe, expect, it } from 'vitest'
import { BACKUP_PARTS } from '../../../background/load-backup-runtime'
import { fakeStorageArea, TEST_SETTINGS } from '../../../test-utils/fakes'
import { createChromeBackupReminderRepository } from './chrome-backup-reminder-repository'
import { createChromeSettingsRepository } from './chrome-settings-repository'

describe('createChromeBackupReminderRepository', () => {
    it('round-trips a versioned record under its own key and survives a settings reset', async () => {
        const area = fakeStorageArea({ [SETTINGS_STORAGE_KEY]: TEST_SETTINGS })
        const repository = createChromeBackupReminderRepository(area, BACKUP_PARTS)
        expect(await repository.load()).toEqual({})
        await repository.save({ startedAt: 1, backedUpAt: 2, snoozedUntil: 3 })
        await createChromeSettingsRepository(area).reset()
        expect(area.data[BACKUP_REMINDER_STORAGE_KEY]).toEqual({ version: 1, startedAt: 1, backedUpAt: 2, snoozedUntil: 3 })
        expect(await repository.load()).toMatchObject({ startedAt: 1, backedUpAt: 2, snoozedUntil: 3 })
        // Saving replaces the record: a field left out is gone.
        await repository.save({ backedUpAt: 9 })
        expect(area.data[BACKUP_REMINDER_STORAGE_KEY]).toEqual({ version: 1, backedUpAt: 9 })
    })

    it('reads a damaged value as nothing recorded', async () => {
        for (const raw of ['soon', { version: 2, backedUpAt: 1 }, { version: 1, backedUpAt: 'yesterday' }, null]) {
            expect(await createChromeBackupReminderRepository(fakeStorageArea({ [BACKUP_REMINDER_STORAGE_KEY]: raw }), BACKUP_PARTS).load(), JSON.stringify(raw)).toEqual({})
        }
    })
})
