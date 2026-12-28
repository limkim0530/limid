import { SYNC_FORMAT, upgradeStored } from '@limid/contracts/stored-formats'
import { createChromeBackupReminderRepository } from '../platform/chrome/storage/chrome-backup-reminder-repository'
import { countChangedSince } from '../platform/chrome/storage/indexeddb-backup-changes'
import { createIndexedDbBackupSnapshotReader } from '../platform/chrome/storage/indexeddb-backup-snapshot-reader'
import { createBackupReminderHandler } from './backup-reminder-handler'
import type { CreateBackupRuntime } from './backup-runtime-api'
import { createBackupSnapshotHandler } from './backup-snapshot-handler'
import { createBackupSnapshotStore } from './backup-snapshot-store'

/** The backup export and the backup reminder. */
export const createBackupRuntime: CreateBackupRuntime = ({ extensionId, area, settings, database, log }, parts) => {
    const snapshots = createBackupSnapshotHandler({ extensionId, parts, store: createBackupSnapshotStore(createIndexedDbBackupSnapshotReader(database, parts), { parts }) })
    const reminder = createBackupReminderHandler({
        extensionId, parts, settings, repository: createChromeBackupReminderRepository(area, parts), countChanged: (since, counted) => countChangedSince(database, since, counted), log,
        async connection() {
            const parsed = parts.schemas.sync.safeParse(upgradeStored(SYNC_FORMAT, (await area.get(parts.syncKey))[parts.syncKey]))
            return parsed.success ? parsed.data : undefined
        },
    })
    return (raw, sender) => snapshots(raw, sender) ?? reminder(raw, sender)
}
