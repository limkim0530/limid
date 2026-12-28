import { DEFAULT_SETTINGS, HISTORY_MAX_ITEMS, historyItemV1Schema, isApiKeyMissing, MAX_VOCABULARY_ITEMS, reconcileSettingsReferences, SETTINGS_STORAGE_KEY, settingsSchema, vocabularyItemV1Schema, type NewHistoryEntry, type Settings } from '@limid/contracts'
import { backupKeysSchema, encryptedKeysSchema } from '@limid/contracts/backup-keys'
import { storedSyncSchema, SYNC_STORAGE_KEY, type StoredSync, type SyncBlocks, type SyncRequest, type SyncState } from '@limid/contracts/sync'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { vi } from 'vitest'
import { createSyncRuntime } from '../background/sync/sync-runtime'
import { SYNC_ALARM, SYNC_PERIOD_MINUTES, type SyncAlarms } from '../background/sync/sync-runtime-api'
import { createChromeSettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { historyDedupeKey } from '../platform/chrome/storage/history-dedupe-key'
import { createDatabaseConnection } from '../platform/chrome/storage/indexeddb-database'
import { createIndexedDbHistoryRepository } from '../platform/chrome/storage/indexeddb-history-repository'
import { createIndexedDbSyncState } from '../platform/chrome/storage/indexeddb-sync-state'
import { createIndexedDbVocabularyRepository, vocabularyDedupeKey } from '../platform/chrome/storage/indexeddb-vocabulary-repository'
import { toStoredHistoryItem } from '../platform/chrome/storage/stored-history-item'
import { fakeStorageArea } from './fakes'
import type { MemoryWebdav } from './webdav'

export const SYNC_ADDRESS = 'https://cloud.example/dav'
export const ALL_BLOCKS: SyncBlocks = { settings: true, vocabulary: true, history: true }
const digest = (algorithm: 'SHA-256', data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> => webcrypto.subtle.digest(algorithm, data)

/** A device with its own real repositories; every device of a test shares the server and the clock. */
export function syncDevice(server: Pick<MemoryWebdav, 'fetch'>, clock: { now: number }, settings?: Settings, limits = { history: HISTORY_MAX_ITEMS, vocabulary: MAX_VOCABULARY_ITEMS }) {
    const area = fakeStorageArea(settings === undefined ? {} : { [SETTINGS_STORAGE_KEY]: settings })
    const repository = createChromeSettingsRepository(area)
    const database = createDatabaseConnection({ indexedDB: new IDBFactory() })
    const now = (): number => ++clock.now
    const history = createIndexedDbHistoryRepository({ connection: database, now, digest })
    const vocabulary = createIndexedDbVocabularyRepository({ connection: database, now, digest })
    const syncDatabase = new IDBFactory()
    /** Name to the minutes it was planned for; a test fires one by calling `alarm`. */
    const planned = new Map<string, number>()
    const alarms: SyncAlarms = {
        get: async (name) => { const minutes = planned.get(name); return minutes === undefined ? undefined : { scheduledTime: Date.now() + minutes * 60_000 } },
        create: async (name, { delayInMinutes }) => { planned.set(name, delayInMinutes) },
        clear: async (name) => planned.delete(name),
    }
    const notify = { history: vi.fn(async () => undefined), vocabulary: vi.fn(async () => undefined), keepAlive: vi.fn(), log: vi.fn() }
    /** A new runtime is what a restarted worker has. */
    const start = () => createSyncRuntime({
        area, alarms, storageKey: SYNC_STORAGE_KEY, settings: repository, defaultSettings: DEFAULT_SETTINGS, database, history, vocabulary, fetch: server.fetch, keepAlive: notify.keepAlive, appVersion: '0.1.0',
        limits,
        schemas: { stored: storedSyncSchema, settings: settingsSchema, history: historyItemV1Schema, vocabulary: vocabularyItemV1Schema, encryptedKeys: encryptedKeysSchema, keys: backupKeysSchema },
        completeSettings: reconcileSettingsReferences, isApiKeyMissing,
        historyKey: (item) => historyDedupeKey(item, digest), vocabularyKey: (term, language) => vocabularyDedupeKey(term, language, digest), toHistoryRow: toStoredHistoryItem,
        onHistoryChanged: notify.history, onVocabularyChanged: notify.vocabulary, log: notify.log, now,
    }, createIndexedDbSyncState(syncDatabase))
    let runtime = start()
    const ask = async (request: SyncRequest): Promise<SyncState> => {
        const response = await runtime.handle(request)
        if (response.type === 'error') throw Object.assign(new Error(response.payload.error.message), response.payload.error)
        return response.payload
    }
    const word = async (term: string) => (await vocabulary.list({ limit: 100 })).items.find((item) => item.term === term)
    const record = async (text: string) => (await history.list({ limit: 100 })).items.find((item) => item.text === text)
    return {
        area, repository, history, vocabulary, notify, ask, planned,
        state: createIndexedDbSyncState(syncDatabase),
        /** What Chrome does with the one that is due. */
        async alarm(name: string = SYNC_ALARM): Promise<void> {
            if (!planned.has(name)) throw new Error(`${name} is not planned`)
            planned.set(name, SYNC_PERIOD_MINUTES)
            await runtime.scheduled()
        },
        restart: (): void => { runtime = start() },
        stored: () => area.data[SYNC_STORAGE_KEY] as StoredSync | undefined,
        connect: (blocks: SyncBlocks = ALL_BLOCKS, payload: Partial<{ url: string; username: string; password: string }> = {}) =>
            ask({ version: 1, type: 'sync.connect', payload: { url: SYNC_ADDRESS, username: 'user', password: 'secret', ...payload, blocks } }),
        sync: (prefer?: 'local' | 'cloud') => ask({ version: 1, type: 'sync.run', ...(prefer ? { prefer } : {}) }),
        async change(update: (settings: Settings) => Settings): Promise<void> { await repository.save(update(await repository.load())) },
        collect: (term: string, description = term) => vocabulary.collect({ term, description, sourceLanguage: 'en', targetLanguage: 'zh-Hans' }),
        translate: (text: string, extra: Partial<NewHistoryEntry> = {}, maxItems = 1000) => history.record({
            text, result: `${text}!`, sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate', providerId: 'p1', providerName: 'P', modelId: 'm', surface: 'workbench', outputRenderingFormat: 'inherit', ...extra,
        }, { maxItems }),
        async forget(term: string): Promise<void> { const item = await word(term); if (item) await runtime.deleting('vocabulary', item.id, () => vocabulary.forget(item.id)) },
        clearWords: () => runtime.deleting('vocabulary', undefined, () => vocabulary.clear()),
        async remove(text: string): Promise<void> { const item = await record(text); if (item) await runtime.deleting('history', item.id, () => history.remove(item.id)) },
        async star(text: string, favorite = true): Promise<void> { const item = await record(text); if (item) await history.setFavorite(item.id, favorite) },
        words: async () => (await vocabulary.list({ limit: 100 })).items.map((item) => item.term).sort(),
        records: async () => (await history.list({ limit: 100 })).items.map((item) => item.text + (item.favorite ? '*' : '')).sort(),
        word, record,
    }
}
