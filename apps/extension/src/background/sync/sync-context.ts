import { TranslationError } from '@limid/core'
import type { SyncBlock } from '@limid/contracts/sync'
import type { SeenState, SyncStateStore } from '../../platform/chrome/storage/indexeddb-sync-state'
import type { CloudFile, WebdavFolder } from '../../platform/webdav/webdav-folder'

export interface SyncContext {
    folder: WebdavFolder
    state: SyncStateStore
    /** Keeps deletions out while local data is merged; never held during a request. */
    exclusive: <T>(operation: () => Promise<T>) => Promise<T>
    header: () => { appVersion: string; time: number }
    /** Started by an alarm; "Sync now" always compares everything. */
    automatic: boolean
}

/** The cloud file, unless an automatic run finds that neither side changed since the last complete sync. */
export async function readChanged({ automatic, folder, state }: SyncContext, block: SyncBlock, here: () => Promise<string>): Promise<{ file: CloudFile | undefined } | { seen: SeenState }> {
    const name = `${block}.json`, seen = automatic ? await state.seen(block) : undefined
    if (!seen) return { file: await folder.read(name) }
    const file = seen.here === await here() ? await folder.readUnless(seen.etag, name) : await folder.read(name)
    return file === 'unchanged' ? { seen } : { file }
}

/** Attempts while other devices keep writing the same file. */
export const SYNC_ROUNDS = 3
export const contended = (): TranslationError => new TranslationError('STORAGE_FAILED', 'Another device keeps changing the cloud file. Try again later.', { reason: 'sync-contended' })
