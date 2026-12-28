import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { createSyncRuntime } from '../src/background/sync/sync-runtime'
import { SYNC_RUNTIME_KEY, type CreateSyncRuntime } from '../src/background/sync/sync-runtime-api'

/** Loaded by the worker only once sync is used. */
export default defineUnlistedScript(() => {
    const create: CreateSyncRuntime = (deps) => createSyncRuntime(deps)
    ;(globalThis as unknown as Record<string, unknown>)[SYNC_RUNTIME_KEY] = create
})
