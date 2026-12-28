import type { HistoryItemV1, VocabularyItemV1 } from '@limid/contracts'
import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup-limits'
import { HISTORY_FORMAT, SYNC_FORMAT, upgradeStored, VOCABULARY_FORMAT } from '@limid/contracts/stored-formats'
import type { StoredSync, SyncBlock, SyncBlockResult, SyncRequest, SyncState } from '@limid/contracts/sync'
import { toPublicError, TranslationError } from '@limid/core'
import { combineHistory, combineVocabulary, fitHistory, fitVocabulary, type SettingsSide } from '@limid/core/sync'
import { normalizeBaseUrl } from '@limid/provider-clients/shared'
import { promisify } from '../../platform/chrome/storage/indexeddb-database'
import { createIndexedDbSyncState, type SyncStateStore } from '../../platform/chrome/storage/indexeddb-sync-state'
import { createWebdavFolder, type WebdavFolder } from '../../platform/webdav/webdav-folder'
import type { SyncContext } from './sync-context'
import { syncEntries } from './sync-entries'
import { unlockKeys } from './sync-keys'
import { planSync, SYNC_ALARM, SYNC_PERIOD_MINUTES, SYNC_RETRY_ALARM, type SyncRuntime, type SyncRuntimeDeps } from './sync-runtime-api'
import { syncSettings } from './sync-settings'

const BLOCKS: readonly SyncBlock[] = ['settings', 'vocabulary', 'history']
/** These concern the server, so the other blocks would fail the same way. */
const STOPS_RUN = new Set(['sync-auth', 'sync-offline', 'sync-timeout', 'sync-redirect', 'sync-not-webdav', 'sync-no-folder', 'sync-server', 'sync-busy'])
/** Says nothing about the connection itself, so there is no reason to wait longer. */
const UNREACHABLE = new Set(['sync-offline', 'sync-timeout'])
const MAX_WAIT_MINUTES = 24 * 60
/** Chrome stops a worker after 30 s of silence, even in the middle of a request. */
const KEEP_ALIVE_INTERVAL_MS = 20_000

/** Failures of this device's own storage share one sentence; where they came from does not help the user. */
const failure = (cause: unknown) => toPublicError(cause instanceof TranslationError && cause.reason?.startsWith('sync-') ? cause
    : new TranslationError('STORAGE_FAILED', 'The data on this device could not be read or saved.', { reason: 'sync-local', cause }))

function normalizeAddress(address: string): string {
    try {
        return normalizeBaseUrl(address).url.href
    } catch (cause) {
        throw new TranslationError('CONFIG_INVALID', 'The server address is not valid.', { reason: 'sync-address', cause })
    }
}

export function createSyncRuntime(deps: SyncRuntimeDeps, state: SyncStateStore = createIndexedDbSyncState()): SyncRuntime {
    const now = deps.now ?? Date.now
    let running = false
    /** The connection being synced; a new one is saved only after its first run. */
    let active: StoredSync | undefined
    let requests: Promise<unknown> = Promise.resolve()
    let localData: Promise<unknown> = Promise.resolve()

    const load = async (): Promise<StoredSync | undefined> => {
        const parsed = deps.schemas.stored.safeParse(upgradeStored(SYNC_FORMAT, (await deps.area.get(deps.storageKey))[deps.storageKey]))
        return parsed.success ? parsed.data : undefined
    }
    const view = (record: StoredSync | undefined): SyncState => {
        if (!record) return { running, results: {} }
        const { url, username, blocks, keys = false, syncedAt, results, error } = record
        return { connection: { url, username, blocks, keys }, running, results, ...(syncedAt === undefined ? {} : { syncedAt }), ...(error === undefined ? {} : { error }) }
    }
    /** The keys belong to the settings. */
    const keepKeys = (record: StoredSync): StoredSync => ({ ...record, keys: record.keys === true && record.blocks.settings })
    const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
        const result = localData.then(operation)
        localData = result.catch(() => undefined)
        return result
    }
    const folderOf = ({ url, username, password }: StoredSync): WebdavFolder =>
        createWebdavFolder({ fetch: deps.fetch, url, username, password, maxBytes: MAX_BACKUP_FILE_BYTES })

    const syncBlock = async (block: SyncBlock, context: SyncContext, options: Parameters<typeof syncSettings>[2]): Promise<SyncBlockResult> => {
        if (block === 'settings') return syncSettings(deps, context, options)
        if (block === 'vocabulary') {
            return syncEntries<VocabularyItemV1>({
                block, limit: deps.limits.vocabulary, capacity: deps.limits.vocabulary, schema: deps.schemas.vocabulary, format: VOCABULARY_FORMAT, combine: combineVocabulary,
                key: (item) => deps.vocabularyKey(item.term, item.sourceLanguage), toRow: (item) => item,
                fit: (entries, here) => fitVocabulary(entries, here, deps.limits.vocabulary),
                repository: deps.vocabulary, notify: deps.onVocabularyChanged,
            }, context)
        }
        const { maxItems } = (await deps.settings.load()).history
        return syncEntries<HistoryItemV1>({
            block, limit: deps.limits.history, capacity: maxItems, schema: deps.schemas.history, format: HISTORY_FORMAT, combine: combineHistory, key: deps.historyKey, toRow: deps.toHistoryRow,
            fit: (entries, here) => fitHistory(entries, here, maxItems, deps.limits.history),
            repository: deps.history, notify: deps.onHistoryChanged,
        }, context)
    }

    /** One block failing leaves the others alone. */
    const run = async (record: StoredSync, { prefer, automatic = false }: { prefer?: SettingsSide | undefined; automatic?: boolean } = {}): Promise<StoredSync> => {
        const { error: _previous, failures = 0, failingSince = now(), ...rest } = record
        const context: SyncContext = { folder: folderOf(record), state, exclusive, header: () => ({ appVersion: deps.appVersion, time: now() }), automatic }
        const results: StoredSync['results'] = {}
        for (const block of BLOCKS) {
            if (!record.blocks[block]) continue
            try {
                results[block] = await syncBlock(block, context, { prefer, withKeys: record.keys === true })
            } catch (cause) {
                const error = failure(cause)
                deps.log({ event: 'sync.failed', error, detail: block })
                if (STOPS_RUN.has(error.reason ?? '')) return { ...rest, results, error, failingSince, failures: UNREACHABLE.has(error.reason ?? '') ? failures : failures + 1 }
                results[block] = { status: 'failed', error }
            }
        }
        const ended = BLOCKS.flatMap((block) => results[block]?.status ?? [])
        return { ...rest, results, ...(ended.every((status) => status === 'done') ? { syncedAt: now() } : {}), ...(ended.includes('failed') ? { failingSince } : {}) }
    }
    /** Runs with the connection known to `deleting`, and until the outcome is saved. */
    const using = async (record: StoredSync, operation: () => Promise<StoredSync>): Promise<StoredSync> => {
        active = record
        running = true
        const keepAlive = setInterval(deps.keepAlive, KEEP_ALIVE_INTERVAL_MS)
        try {
            const next = await operation()
            running = false
            await deps.area.set({ [deps.storageKey]: next })
            return next
        } finally {
            clearInterval(keepAlive)
            running = false
            active = undefined
        }
    }

    const planNext = async (): Promise<void> => {
        await planSync(deps.alarms, SYNC_ALARM, SYNC_PERIOD_MINUTES)
        await deps.alarms.clear(SYNC_RETRY_ALARM)
    }
    const planNone = (): Promise<unknown> => Promise.all([SYNC_ALARM, SYNC_RETRY_ALARM].map((name) => deps.alarms.clear(name)))
    const runSaved = async (saved: StoredSync, operation: () => Promise<StoredSync>): Promise<StoredSync> => {
        await planNext()
        const next = await using(saved, operation)
        if (next.error && !UNREACHABLE.has(next.error.reason ?? '')) {
            await planSync(deps.alarms, SYNC_RETRY_ALARM, Math.min(SYNC_PERIOD_MINUTES * 2 ** ((next.failures ?? 1) - 1), MAX_WAIT_MINUTES))
            await deps.alarms.clear(SYNC_ALARM)
        }
        return next
    }

    const answer = async (request: SyncRequest): Promise<SyncState> => {
        const saved = await load()
        switch (request.type) {
            case 'sync.connect': {
                const { username, blocks, password } = request.payload
                const url = normalizeAddress(request.payload.url)
                const known = saved?.url === url && saved.username === username ? saved : undefined
                // Without a user name there is nothing to log in with.
                const secret = password ?? known?.password ?? (username === '' ? '' : undefined)
                if (secret === undefined) throw new TranslationError('CONFIG_INVALID', 'Enter the password.', { reason: 'sync-password' })
                const { error: _error, ...kept } = known ?? { version: 1 as const, results: {} }
                const record = keepKeys({ ...kept, url, username, password: secret, blocks })
                const connected = await using(record, async () => {
                    await folderOf(record).prepare()
                    // Another place holds another state; nothing on this device may be deleted because of it.
                    if (known) for (const block of BLOCKS.filter((candidate) => !blocks[candidate])) await state.clear(block)
                    else await state.clear()
                    const next = await run(record)
                    if (next.error) {
                        const { code, message, retryable, reason = 'sync-server', status } = next.error
                        throw new TranslationError(code, message, { retryable, reason, ...(status === undefined ? {} : { status }) })
                    }
                    return next
                })
                await planNext()
                return view(connected)
            }
            case 'sync.blocks': {
                if (!saved) return view(saved)
                const blocks = request.payload, off = BLOCKS.filter((block) => !blocks[block])
                const next = keepKeys({ ...saved, blocks, results: Object.fromEntries(Object.entries(saved.results).filter(([block]) => blocks[block as SyncBlock])) })
                await deps.area.set({ [deps.storageKey]: next })
                for (const block of off) await state.clear(block)
                return view(next)
            }
            case 'sync.run':
                return view(saved && await runSaved(saved, () => run(saved, { prefer: request.prefer })))
            case 'sync.keys': {
                if (!saved?.blocks.settings) return view(saved)
                const { payload } = request
                if (payload.on) {
                    return view(await runSaved(saved, async () => {
                        await unlockKeys(deps, state, (await folderOf(saved).read('settings.json'))?.text, payload)
                        return run({ ...saved, keys: true })
                    }))
                }
                const { settings } = saved.results
                const next: StoredSync = { ...saved, keys: false, results: { ...saved.results, ...(settings?.status === 'done' ? { settings: { ...settings, keys: 'available' } } : {}) } }
                await deps.area.set({ [deps.storageKey]: next })
                await state.saveVault(undefined)
                return view(next)
            }
            case 'sync.disconnect':
                await planNone()
                await deps.area.remove(deps.storageKey)
                await state.clear()
                return view(undefined)
            case 'sync.status':
                return view(active ?? saved)
        }
    }

    const queued = <T>(operation: () => Promise<T>): Promise<T> => {
        const result = requests.then(operation)
        requests = result.catch(() => undefined)
        return result
    }

    return {
        async handle(request) {
            const reply = request.type === 'sync.status' ? answer(request) : queued(() => answer(request))
            try {
                return { version: 1, type: 'sync.state', payload: await reply }
            } catch (cause) {
                return { version: 1, type: 'error', payload: { error: failure(cause) } }
            }
        },
        scheduled: () => queued(async () => {
            const saved = await load()
            if (!saved) await planNone()
            else if (BLOCKS.some((block) => saved.blocks[block])) await runSaved(saved, () => run(saved, { automatic: true }))
            else await planNext()
        }),
        deleting: (block, id, remove) => exclusive(async () => {
            if ((active ?? await load())?.blocks[block]) {
                const store = (await deps.database.open()).transaction(block, 'readonly').objectStore(block)
                const rows = await promisify(store.getAll(id) as IDBRequest<{ dedupeKey: string; updatedAt: number }[]>)
                if (rows.length > 0) await state.recordDeleted(block, rows.map((row) => [row.dedupeKey, row.updatedAt]))
            }
            return remove()
        }),
    }
}
