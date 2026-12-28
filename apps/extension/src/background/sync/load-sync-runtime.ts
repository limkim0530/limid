import { SYNC_STORAGE_KEY, syncRequestSchema, type SyncResponse } from '@limid/contracts/sync'
import { isExtensionPage, type MessageSenderInfo } from '../management-handler'
import { onDemandScript } from '../on-demand-script'
import { planSync, SYNC_ALARM, SYNC_RETRY_ALARM, SYNC_RUNTIME_KEY, type CreateSyncRuntime, type SyncRuntime, type SyncRuntimeDeps } from './sync-runtime-api'

const script = onDemandScript('sync-runtime.js', SYNC_RUNTIME_KEY)

/** From the first of several changes, so they are synced together. */
const SOON_MINUTES = 1

/** The worker's side of the sync: who may ask, when it runs, and whether the script is needed at all. */
export function createSyncGate(extensionId: string, { accepted, ...deps }: Omit<SyncRuntimeDeps, 'storageKey'> & { accepted: () => Promise<boolean> }) {
    let runtime: SyncRuntime | undefined
    const load = (): SyncRuntime => runtime ??= (script.load() as CreateSyncRuntime)({ ...deps, storageKey: SYNC_STORAGE_KEY })
    const connected = async (): Promise<boolean> => (await deps.area.get(SYNC_STORAGE_KEY))[SYNC_STORAGE_KEY] !== undefined
    const soon = (): Promise<void> => planSync(deps.alarms, SYNC_ALARM, SOON_MINUTES)
    /** Settings, or the list of words. Without a connection, and while waiting after an error, there is no such alarm to bring forward. */
    const changed = async (): Promise<void> => {
        const next = await deps.alarms.get(SYNC_ALARM)
        if (next && next.scheduledTime > Date.now() + SOON_MINUTES * 60_000) await soon()
    }
    return {
        changed,
        /** After a browser start, an update or the user's agreement: alarms may be gone, and it is a reason to try again. */
        started: async (): Promise<void> => {
            if (!await accepted() || !await connected()) return
            await soon()
            await deps.alarms.clear(SYNC_RETRY_ALARM)
        },
        alarm: async (name: string): Promise<void> => {
            if (name !== SYNC_ALARM && name !== SYNC_RETRY_ALARM) return
            // After a withdrawal there is nothing to wait for; `started` plans the next run.
            if (await accepted()) await load().scheduled()
            else await deps.alarms.clear(name)
        },
        handle: (raw: unknown, sender: MessageSenderInfo): Promise<SyncResponse> | undefined => {
            const parsed = syncRequestSchema.safeParse(raw)
            // A script that cannot be loaded is answered like any other failed request.
            return parsed.success && isExtensionPage(sender, extensionId, 'options.html') ? Promise.resolve().then(async () => {
                const response = await load().handle(parsed.data)
                if (parsed.data.type === 'sync.blocks') await changed().catch(() => undefined)
                return response
            }) : undefined
        },
        /** Without a connection a deletion never depends on the sync. */
        deleting: async (block: 'history' | 'vocabulary', id: string | undefined, remove: () => Promise<boolean>): Promise<boolean> =>
            runtime || await connected() ? load().deleting(block, id, remove) : remove(),
    }
}

export const prepareSyncRuntime = script.prepare
