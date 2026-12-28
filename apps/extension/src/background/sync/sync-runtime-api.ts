import type { HistoryItemV1, ProviderSettings, Settings, VocabularyItemV1 } from '@limid/contracts'
import type { BackupKey, EncryptedKeys } from '@limid/contracts/backup-keys'
import type { StoredSync, SyncRequest, SyncResponse } from '@limid/contracts/sync'
import type { FetchLike } from '@limid/provider-clients'
import type { SettingsRepository, StorageAreaLike } from '../../platform/chrome/storage/chrome-settings-repository'
import type { DatabaseConnection, ExclusiveWrites } from '../../platform/chrome/storage/indexeddb-database'
import type { DiagnosticLogger } from '../diagnostics'
import type { Schema } from '../on-demand-script'

export const SYNC_RUNTIME_KEY = '_sync'

/** The next run; a change on this device brings it forward. */
export const SYNC_ALARM = 'sync'
/** Takes its place while waiting after an error, so that changes have nothing to bring forward. */
export const SYNC_RETRY_ALARM = 'sync-retry'
export const SYNC_PERIOD_MINUTES = 30
/** Structural subset of `chrome.alarms`. */
export interface SyncAlarms {
    get: (name: string) => Promise<{ scheduledTime: number } | undefined>
    create: (name: string, info: { delayInMinutes: number; periodInMinutes: number }) => Promise<void>
    clear: (name: string) => Promise<unknown>
}
/** Chrome repeats it, so a run that breaks off is not the last one. */
export const planSync = (alarms: SyncAlarms, name: string, delayInMinutes: number): Promise<void> => alarms.create(name, { delayInMinutes, periodInMinutes: SYNC_PERIOD_MINUTES })

/** Whatever needs a schema comes from the worker, which has them already; the script carries none. */
export interface SyncRuntimeDeps {
    area: Pick<StorageAreaLike, 'get' | 'set' | 'remove'>
    /** Of the connection in `area`. */
    storageKey: string
    alarms: SyncAlarms
    settings: Pick<SettingsRepository, 'load' | 'save'>
    defaultSettings: Settings
    database: DatabaseConnection
    history: ExclusiveWrites
    vocabulary: ExclusiveWrites
    fetch: FetchLike
    keepAlive: () => void
    appVersion: string
    limits: { history: number; vocabulary: number }
    schemas: { stored: Schema<StoredSync>; settings: Schema<Settings>; history: Schema<HistoryItemV1>; vocabulary: Schema<VocabularyItemV1>; encryptedKeys: Schema<EncryptedKeys>; keys: Schema<BackupKey[]> }
    completeSettings: (settings: Settings) => Settings
    isApiKeyMissing: (provider: ProviderSettings) => boolean
    historyKey: (item: HistoryItemV1) => Promise<string>
    vocabularyKey: (term: string, sourceLanguage: string) => Promise<string>
    toHistoryRow: (item: HistoryItemV1) => unknown
    onHistoryChanged: () => Promise<void>
    onVocabularyChanged: () => Promise<void>
    log: DiagnosticLogger
    now?: () => number
}

export interface SyncRuntime {
    handle(request: SyncRequest): Promise<SyncResponse>
    /** One of the alarms fired. */
    scheduled(): Promise<void>
    /** Notes what is about to be deleted (one entry, or all without an id) before `remove` deletes it, and never while a merge is running. */
    deleting(block: 'history' | 'vocabulary', id: string | undefined, remove: () => Promise<boolean>): Promise<boolean>
}

export type CreateSyncRuntime = (deps: SyncRuntimeDeps) => SyncRuntime
