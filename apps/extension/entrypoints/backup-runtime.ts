import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { createBackupRuntime } from '../src/background/backup-runtime'
import { BACKUP_RUNTIME_KEY } from '../src/background/backup-runtime-api'

/** Loaded by the worker only for a backup export or the backup reminder. */
export default defineUnlistedScript(() => {
    (globalThis as unknown as Record<string, unknown>)[BACKUP_RUNTIME_KEY] = createBackupRuntime
})
