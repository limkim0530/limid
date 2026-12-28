import { SYNC_FORMAT } from '@limid/contracts/stored-formats'
import { describe, expect, it, vi } from 'vitest'
import type { DatabaseConnection } from '../platform/chrome/storage/indexeddb-database'
import { createChromeSettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { fakeStorageArea, TEST_SETTINGS } from '../test-utils/fakes'
import { listStep, readSample } from '../test-utils/older-format'
import { createBackupRuntime } from './backup-runtime'
import { BACKUP_PARTS } from './load-backup-runtime'

describe('createBackupRuntime', () => {
    it('notices a sync problem in the record of an older version', async () => {
        listStep(SYNC_FORMAT.steps, 0, ({ address, ...rest }) => ({ ...rest, url: address }))
        const { url, ...record } = readSample('sync-1')[1]!
        const area = fakeStorageArea({ settings: TEST_SETTINGS, sync: { ...record, version: 0, address: url } })
        const runtime = createBackupRuntime({ extensionId: 'ext', area, settings: createChromeSettingsRepository(area), database: { open: vi.fn<DatabaseConnection['open']>() }, log: vi.fn() }, BACKUP_PARTS)
        expect(await runtime({ version: 1, type: 'backup.reminder.check' }, { id: 'ext', url: 'chrome-extension://ext/sidepanel.html' })).toMatchObject({ payload: { sync: { problem: 'conflict' } } })
    })
})
