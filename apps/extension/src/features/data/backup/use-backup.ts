import { MAX_IMPORT_BATCH, type HistoryImportResult, type Settings, type VocabularyImportResult } from '@limid/contracts'
import type { BackupFileV1, BackupKey } from '@limid/contracts/backup'
import { MIN_PASSPHRASE_LENGTH } from '@limid/contracts/backup-limits'
import { BACKUP_SNAPSHOT_MAX_AGE_MS, backupExportError } from '@limid/contracts/backup-snapshot'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BackupClient } from '../../../platform/chrome/runtime/backup-client'
import type { LastBackupClient } from '../../../platform/chrome/runtime/backup-reminder-client'
import type { HistoryClient } from '../../../platform/chrome/runtime/history-client'
import { RequestError } from '../../../platform/chrome/runtime/request-error'
import type { SettingsClient } from '../../../platform/chrome/runtime/settings-client'
import type { VocabularyClient } from '../../../platform/chrome/runtime/vocabulary-client'
import type { SettingsMutationLease } from '../../settings/settings-read-owner'
import type { GeneralSectionScope } from '../../settings/general-section-context'
import { backupFileName, buildBackup, buildBackupBlob, collectKeys, downloadBlob, readAppVersion } from './build-backup'
import { buildVocabularyExportBlob, vocabularyExportFileName, type VocabularyExportFormat } from './build-vocabulary-export'
import { decryptKeys, encryptKeys } from './key-envelope'
import { parseBackupFile, prepareSettingsImport, type BackupSummary } from './parse-backup'
import { readSnapshot, type SnapshotData } from './read-snapshot'

export type BackupBlock = 'settings' | 'history' | 'vocabulary'
export type BlockSelection = Record<BackupBlock, boolean>

export interface BackupClients {
    settings: Pick<SettingsClient, 'load' | 'save'>
    history: Pick<HistoryClient, 'count' | 'subscribe'>
    vocabulary: Pick<VocabularyClient, 'count' | 'subscribe'>
    backup: BackupClient
    /** Remembers when a full backup was made. */
    lastBackup?: LastBackupClient | undefined
}

export interface UseBackupOptions {
    /** Receives the settings the worker answered the import save with; the page adopts them like a reload. */
    onSettingsImported: (next: Settings) => void
    now?: () => Date
    appVersion?: string
    download?: (blob: Blob, fileName: string) => void
    canExport?: boolean
    settingsBusy?: boolean | undefined
    beginSettingsImport?: (() => SettingsMutationLease | undefined) | undefined
    scope?: GeneralSectionScope | undefined
}

export type ExportProgress = { stage: 'settings' | 'capture' | 'file' }
    | { stage: 'transfer'; block: 'history' | 'vocabulary'; loaded: number; total: number }

export type VocabularyExportState =
    | { status: 'idle' }
    | { status: 'running'; format: VocabularyExportFormat; progress: { stage: 'capture' | 'file' } | { stage: 'transfer'; loaded: number; total: number } }
    | { status: 'download-started'; format: VocabularyExportFormat; count: number; fileName: string }
    | { status: 'empty'; format: VocabularyExportFormat }
    | { status: 'failed'; format: VocabularyExportFormat; failure: unknown }

export type BlockOutcome<T> = { status: 'done'; result: T } | { status: 'failed'; failure: unknown; partial?: T } | { status: 'not-run' }

/** One entry per block the user selected, in import order; a failure stops the blocks after it. */
export interface ImportResults {
    settings?: BlockOutcome<Settings>
    history?: BlockOutcome<HistoryImportResult>
    vocabulary?: BlockOutcome<VocabularyImportResult>
}

export interface LoadedBackup {
    name: string
    file: BackupFileV1
    summary: BackupSummary
}

/** The encrypted keys of the loaded file. */
export interface KeyImport {
    selected: boolean
    status: 'locked' | 'unlocking' | 'failed' | 'unlocked'
    /** Keys read from the file once it is unlocked. */
    count: number
}

export interface BackupState {
    counts: { history: number | undefined; vocabulary: number | undefined }
    exportBlocks: BlockSelection
    /** Exactly the user's selection, including empty or unknown stores. */
    effectiveExportBlocks: BlockSelection
    setExportBlock: (block: BackupBlock, selected: boolean) => void
    includeKeys: boolean
    setIncludeKeys: (value: boolean) => void
    exporting: boolean
    exportKind: 'backup' | 'vocabulary' | undefined
    exportProgress: ExportProgress | undefined
    exported: boolean
    exportFailure: unknown
    /** Keys are only ever written encrypted: with `includeKeys` the export needs a passphrase and does nothing without one. */
    exportBackup: (passphrase?: string) => Promise<void>
    vocabularyExport: VocabularyExportState
    exportVocabulary: (format: VocabularyExportFormat) => Promise<void>
    loaded: LoadedBackup | undefined
    /** A carried PublicError with a `backup-*` sub-code, or the raw cause of a client failure. */
    loadFailure: unknown
    choosingFile: boolean
    chooseFile: (file: File) => Promise<void>
    importBlocks: BlockSelection
    setImportBlock: (block: BackupBlock, selected: boolean) => void
    /** Undefined when the file carries no encrypted keys. */
    keyImport: KeyImport | undefined
    setImportKeys: (selected: boolean) => void
    unlockKeys: (passphrase: string) => Promise<void>
    /** The settings wait for the passphrase, or for the user to leave the keys out. */
    keysLocked: boolean
    /** Providers left without a key by this import, and those whose address no longer matches their key. */
    missingKeys: string[]
    movedKeys: string[]
    importing: boolean
    importProgress: { done: number; total: number } | undefined
    results: ImportResults | undefined
    importBackup: () => Promise<void>
    settingsBusy: boolean
    scope: GeneralSectionScope | undefined
    canStart: () => boolean
}

const ALL: BlockSelection = { settings: true, history: true, vocabulary: true }
const NONE: BlockSelection = { settings: false, history: false, vocabulary: false }
const NO_NAMES: string[] = []
const LOCKED: { status: KeyImport['status']; keys: BackupKey[] } = { status: 'locked', keys: [] }

/** Observe the underlying promise after abort as well; no late rejection or completion is left unhandled. */
function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const abort = (): void => {
            signal.removeEventListener('abort', abort)
            const reason: unknown = signal.reason
            reject(reason instanceof Error ? reason : new DOMException('Backup operation cancelled', 'AbortError'))
        }
        signal.addEventListener('abort', abort, { once: true })
        void promise.then((value) => { signal.removeEventListener('abort', abort); resolve(value) }, (error: unknown) => {
            signal.removeEventListener('abort', abort)
            reject(error instanceof Error ? error : new Error('Backup operation failed'))
        })
        if (signal.aborted) abort()
    })
}
interface BackupOperation { generation: number; controller: AbortController }
type ExportPlan = { kind: 'backup'; selected: BlockSelection; passphrase: string | undefined } | { kind: 'vocabulary'; format: VocabularyExportFormat }
function sameClients(left: BackupClients, right: BackupClients): boolean {
    return left.settings === right.settings && left.history === right.history && left.vocabulary === right.vocabulary && left.backup === right.backup
}

function chunks<T>(items: T[]): T[][] {
    const out: T[][] = []
    for (let index = 0; index < items.length; index += MAX_IMPORT_BATCH) out.push(items.slice(index, index + MAX_IMPORT_BATCH))
    return out
}

/**
 * Options-page state for the backup export and import. Export freezes saved
 * settings and one database snapshot; import parses on the page, shows a
 * summary, then submits settings as a regular save and history / vocabulary in
 * batches.
 */
export function useBackup(clients: BackupClients, options: UseBackupOptions): BackupState {
    const [counts, setCounts] = useState<BackupState['counts']>({ history: undefined, vocabulary: undefined })
    const [exportBlocks, setExportBlocks] = useState<BlockSelection>(ALL)
    const [includeKeys, updateIncludeKeys] = useState(false)
    const [exporting, setExporting] = useState(false)
    const [exportKind, setExportKind] = useState<BackupState['exportKind']>()
    const [exportProgress, setExportProgress] = useState<ExportProgress>()
    const [exported, setExported] = useState(false)
    const [exportFailure, setExportFailure] = useState<unknown>()
    const [vocabularyExport, setVocabularyExport] = useState<VocabularyExportState>({ status: 'idle' })
    const [loaded, setLoaded] = useState<LoadedBackup>()
    /** The saved settings when the file was chosen; the import reads them again. */
    const [savedSettings, setSavedSettings] = useState<Settings>()
    const [importKeys, updateImportKeys] = useState(true)
    const [unlock, setUnlock] = useState<{ status: KeyImport['status']; keys: BackupKey[] }>(LOCKED)
    const loadedRef = useRef(loaded)
    loadedRef.current = loaded
    const [loadFailure, setLoadFailure] = useState<unknown>()
    const [choosingFile, setChoosingFile] = useState(false)
    const [importBlocks, setImportBlocks] = useState<BlockSelection>(NONE)
    const [importing, setImporting] = useState(false)
    const [importProgress, setImportProgress] = useState<{ done: number; total: number }>()
    const [results, setResults] = useState<ImportResults>()
    const busyRef = useRef(false)
    const mountedRef = useRef(true)
    const generationRef = useRef(0)
    const operationRef = useRef<BackupOperation | undefined>(undefined)
    const settingsLeaseRef = useRef<SettingsMutationLease | undefined>(undefined)
    const clientsRef = useRef(clients)
    clientsRef.current = clients
    const optionsRef = useRef(options)
    optionsRef.current = options
    const canStart = useCallback(() => mountedRef.current && sameClients(clients, clientsRef.current) && optionsRef.current.scope?.canStart() !== false,
        [clients.settings, clients.history, clients.vocabulary, clients.backup])
    const refreshCounts = useRef<(() => void) | undefined>(undefined)

    useEffect(() => {
        let cancelled = false
        let generation = 0
        const refresh = (): void => {
            const token = ++generation
            const current = () => !cancelled && token === generation
            void clients.history.count().then((history) => { if (current()) setCounts((previous) => ({ ...previous, history })) }).catch(() => { if (current()) setCounts((previous) => ({ ...previous, history: undefined })) })
            void clients.vocabulary.count().then((vocabulary) => { if (current()) setCounts((previous) => ({ ...previous, vocabulary })) }).catch(() => { if (current()) setCounts((previous) => ({ ...previous, vocabulary: undefined })) })
        }
        refreshCounts.current = refresh
        refresh()
        const stops = [clients.history.subscribe(refresh), clients.vocabulary.subscribe(refresh)]
        const focus = () => refresh()
        const visible = () => { if (document.visibilityState === 'visible') refresh() }
        window.addEventListener('focus', focus)
        document.addEventListener('visibilitychange', visible)
        return () => {
            cancelled = true
            generation += 1
            window.removeEventListener('focus', focus)
            document.removeEventListener('visibilitychange', visible)
            if (refreshCounts.current === refresh) refreshCounts.current = undefined
            for (const stop of stops) stop()
        }
    }, [clients.history, clients.vocabulary])

    useEffect(() => {
        mountedRef.current = true
        setExporting(false)
        setExportKind(undefined)
        setExportProgress(undefined)
        setExported(false)
        setExportFailure(undefined)
        setVocabularyExport({ status: 'idle' })
        setChoosingFile(false)
        setImporting(false)
        setImportProgress(undefined)
        return () => {
            mountedRef.current = false
            settingsLeaseRef.current?.release()
            settingsLeaseRef.current = undefined
            operationRef.current?.controller.abort()
            operationRef.current = undefined
            generationRef.current += 1
            busyRef.current = false
        }
        // Compare concrete clients. Rebuilding their container is a normal parent render.
    }, [clients.settings, clients.history, clients.vocabulary, clients.backup])

    const effectiveExportBlocks = exportBlocks

    const setExportBlock = useCallback((block: BackupBlock, selected: boolean): void => { if (!busyRef.current && canStart()) setExportBlocks(previous => ({ ...previous, [block]: selected })) }, [canStart])
    const setImportBlock = useCallback((block: BackupBlock, selected: boolean): void => { if (!busyRef.current && canStart()) setImportBlocks(previous => ({ ...previous, [block]: selected })) }, [canStart])
    const setIncludeKeys = useCallback((value: boolean): void => { if (!busyRef.current && canStart()) updateIncludeKeys(value) }, [canStart])

    const runExport = useCallback(async (plan: ExportPlan): Promise<void> => {
        const current = { ...optionsRef.current }
        if (!canStart() || busyRef.current || current.canExport === false || (plan.kind === 'backup' && !plan.selected.settings && !plan.selected.history && !plan.selected.vocabulary)) return
        const operation: BackupOperation = { generation: ++generationRef.current, controller: new AbortController() }
        operationRef.current = operation
        const signal = operation.controller.signal
        const captured = { settings: clients.settings, history: clients.history, vocabulary: clients.vocabulary, backup: clients.backup }
        const { lastBackup } = clients
        const owns = (): boolean => mountedRef.current && operationRef.current === operation && generationRef.current === operation.generation && sameClients(captured, clientsRef.current)
        const guard = (): void => {
            if (!owns()) throw new DOMException('Backup operation replaced', 'AbortError')
            signal.throwIfAborted()
        }
        // Both outlets reserve the same synchronous gate, before any work can yield.
        const timeout = setTimeout(() => operation.controller.abort(new RequestError(backupExportError('backup-export-failed'))), BACKUP_SNAPSHOT_MAX_AGE_MS)
        busyRef.current = true
        const report = current.scope?.beginOperation('data-transfer')
        let succeeded = false
        setExporting(true)
        setExportKind(plan.kind)
        if (plan.kind === 'backup') {
            setExported(false)
            setExportFailure(undefined)
        } else setVocabularyExport({ status: 'running', format: plan.format, progress: { stage: 'capture' } })
        try {
            // Freeze date and download callback even if Options rerenders at midnight.
            const now = new Date((current.now?.() ?? new Date()).getTime())
            const download = current.download ?? downloadBlob
            const frozen = plan.kind === 'backup' ? { ...plan, appVersion: current.appVersion ?? readAppVersion() } : plan
            const run = async (): Promise<void> => {
                guard()
                if (frozen.kind === 'vocabulary') {
                    const data = await readSnapshot(captured.backup, { history: false, vocabulary: true }, signal, (progress) => {
                        if (owns() && !signal.aborted) setVocabularyExport({ status: 'running', format: frozen.format,
                            progress: { stage: 'transfer', loaded: progress.loaded, total: progress.total } })
                    })
                    guard()
                    const rows = data.vocabulary
                    if (!rows) throw new RequestError(backupExportError('backup-export-invalid'))
                    if (!rows.length) {
                        setVocabularyExport({ status: 'empty', format: frozen.format })
                        succeeded = true
                        return
                    }
                    setVocabularyExport({ status: 'running', format: frozen.format, progress: { stage: 'file' } })
                    const blob = await buildVocabularyExportBlob(rows.map(({ term, description }) => ({ term, description })), frozen.format, signal)
                    guard()
                    const fileName = vocabularyExportFileName(now, frozen.format)
                    download(blob, fileName)
                    if (owns() && !signal.aborted) { setVocabularyExport({ status: 'download-started', format: frozen.format, count: rows.length, fileName }); succeeded = true }
                } else {
                    const { selected } = frozen
                    if (selected.settings) setExportProgress({ stage: 'settings' })
                    const settings = selected.settings ? structuredClone(await captured.settings.load()) : undefined
                    guard()
                    let data: SnapshotData = {}
                    if (selected.history || selected.vocabulary) {
                        setExportProgress({ stage: 'capture' })
                        data = await readSnapshot(captured.backup, { history: selected.history, vocabulary: selected.vocabulary }, signal,
                            (progress) => { if (owns() && !signal.aborted) setExportProgress({ stage: 'transfer', ...progress }) })
                    }
                    guard()
                    setExportProgress({ stage: 'file' })
                    const keys = settings && frozen.passphrase !== undefined ? collectKeys(settings) : []
                    const encryptedKeys = keys.length > 0 && frozen.passphrase !== undefined ? await encryptKeys(keys, frozen.passphrase) : undefined
                    guard()
                    const file = buildBackup({ settings, ...data, encryptedKeys, exportedAt: now, appVersion: frozen.appVersion })
                    const blob = await buildBackupBlob(file, signal)
                    guard()
                    download(blob, backupFileName(now))
                    // Changes are counted from the start of this export: what came in while it ran belongs to the next one.
                    if (selected.history && selected.vocabulary) void lastBackup?.record(now.getTime()).catch(() => undefined)
                    if (owns() && !signal.aborted) { setExported(true); succeeded = true }
                }
            }
            await withAbort(run(), signal)
        } catch (reason) {
            if (owns()) {
                const failure: unknown = reason ?? new RequestError(backupExportError('backup-export-failed'))
                if (plan.kind === 'backup') setExportFailure(failure)
                else setVocabularyExport({ status: 'failed', format: plan.format, failure })
            }
        } finally {
            clearTimeout(timeout)
            if (owns()) {
                busyRef.current = false
                operationRef.current = undefined
                setExporting(false)
                setExportKind(undefined)
                if (plan.kind === 'backup') setExportProgress(undefined)
                report?.complete(succeeded ? 'succeeded' : 'failed')
            }
        }
    }, [clients.settings, clients.history, clients.vocabulary, clients.backup, canStart])

    const exportBackup = useCallback(async (passphrase = ''): Promise<void> => {
        const withKeys = includeKeys && exportBlocks.settings
        if (withKeys && passphrase.length < MIN_PASSPHRASE_LENGTH) return
        await runExport({ kind: 'backup', selected: { ...exportBlocks }, passphrase: withKeys ? passphrase : undefined })
    }, [runExport, exportBlocks, includeKeys])
    const exportVocabulary = useCallback((format: VocabularyExportFormat) => runExport({ kind: 'vocabulary', format }), [runExport])

    const chooseFile = useCallback(async (file: File): Promise<void> => {
        if (!canStart() || busyRef.current) return
        const generation = ++generationRef.current
        const current = (): boolean => mountedRef.current && generationRef.current === generation && sameClients(clients, clientsRef.current)
        busyRef.current = true
        const report = optionsRef.current.scope?.beginOperation('data-transfer')
        let succeeded = false
        setChoosingFile(true)
        setLoaded(undefined)
        setSavedSettings(undefined)
        updateImportKeys(true)
        setUnlock(LOCKED)
        setLoadFailure(undefined)
        setResults(undefined)
        setImportBlocks(NONE)
        try {
            const parsed = await parseBackupFile(file)
            if (!current()) return
            if (!parsed.ok) {
                setLoadFailure(new RequestError({ code: 'CONFIG_INVALID', message: 'The backup file could not be imported.', retryable: false, reason: parsed.reason }))
                return
            }
            // Which keys will be missing depends on the saved settings; a file without a settings block needs nothing from the worker.
            const saved = parsed.file.settings ? await clients.settings.load() : undefined
            if (!current()) return
            setLoaded({ name: file.name, file: parsed.file, summary: parsed.summary })
            setSavedSettings(saved)
            setImportBlocks({
                settings: parsed.file.settings !== undefined,
                history: parsed.file.history !== undefined,
                vocabulary: parsed.file.vocabulary !== undefined,
            })
            succeeded = true
        } catch (reason) {
            if (current()) setLoadFailure(reason ?? new Error('load failed'))
        } finally {
            if (current()) { busyRef.current = false; setChoosingFile(false); report?.complete(succeeded ? 'succeeded' : 'failed') }
        }
    }, [clients.settings, clients.history, clients.vocabulary, clients.backup, canStart])

    const setImportKeys = useCallback((selected: boolean): void => { if (!busyRef.current && canStart()) updateImportKeys(selected) }, [canStart])
    const unlockKeys = useCallback(async (passphrase: string): Promise<void> => {
        const envelope = loaded?.file.encryptedKeys
        if (!envelope || !passphrase || !canStart() || busyRef.current) return
        setUnlock({ status: 'unlocking', keys: [] })
        const keys = await decryptKeys(envelope, passphrase)
        if (mountedRef.current && loadedRef.current === loaded) setUnlock(keys ? { status: 'unlocked', keys } : { status: 'failed', keys: [] })
    }, [loaded, canStart])

    const fromFile = importKeys ? unlock.keys : LOCKED.keys
    const keysLocked = loaded?.file.encryptedKeys !== undefined && importBlocks.settings && importKeys && unlock.status !== 'unlocked'
    const prepared = useMemo(() => loaded?.file.settings && savedSettings ? prepareSettingsImport(loaded.file.settings, savedSettings, fromFile) : undefined, [loaded, savedSettings, fromFile])

    const importBackup = useCallback(async (): Promise<void> => {
        const options = optionsRef.current
        if (!canStart() || busyRef.current || !loaded || keysLocked || options.canExport === false) return
        const { file } = loaded
        const plan: BackupBlock[] = (['settings', 'history', 'vocabulary'] as const).filter((block) => importBlocks[block] && file[block] !== undefined)
        if (!plan.length) return
        const hasSettings = plan.includes('settings')
        if (hasSettings && options.settingsBusy) return
        const lease = hasSettings ? options.beginSettingsImport?.() : undefined
        if (hasSettings && options.beginSettingsImport && !lease) return
        settingsLeaseRef.current = lease
        const generation = ++generationRef.current
        const captured = { ...clients }
        const owns = (): boolean => mountedRef.current && generationRef.current === generation && sameClients(captured, clientsRef.current)
        const current = (): boolean => owns() && (!lease || lease.current())
        const onImported = options.onSettingsImported
        busyRef.current = true
        const report = options.scope?.beginOperation('data-transfer')
        let succeeded = false
        setImporting(true)
        setResults(undefined)
        const batches = { settings: 1, history: chunks(file.history ?? []).length, vocabulary: chunks(file.vocabulary ?? []).length }
        const total = plan.reduce((sum, block) => sum + batches[block], 0)
        let done = 0
        const step = (): void => { done += 1; if (current()) setImportProgress({ done, total }) }
        const outcome: ImportResults = {}
        let historyPartial: HistoryImportResult | undefined
        let historyCommittedBatches = 0
        let vocabularyPartial: VocabularyImportResult | undefined
        let vocabularyCommittedBatches = 0
        for (const block of plan) outcome[block] = { status: 'not-run' }
        const publish = (): void => { if (current()) setResults({ ...outcome }) }
        setImportProgress({ done, total })
        try {
            for (const block of plan) {
                if (!current()) return
                try {
                    if (block === 'settings' && file.settings) {
                        // Re-checked against the settings saved right now, not the ones read when the file was chosen.
                        const prepared = prepareSettingsImport(file.settings, await clients.settings.load(), fromFile)
                        if (!current()) return
                        const next = await clients.settings.save(prepared.settings)
                        if (!current()) return
                        onImported(next)
                        outcome.settings = { status: 'done', result: next }
                        step()
                    } else if (block === 'history' && file.history) {
                        const result: HistoryImportResult = { added: 0, updated: 0, skipped: 0, overflow: 0, pruned: 0 }
                        historyPartial = result
                        for (const batch of chunks(file.history)) {
                            if (!current()) return
                            const part = await clients.backup.importHistory(batch)
                            if (!current()) return
                            result.added += part.added
                            result.updated += part.updated
                            result.skipped += part.skipped
                            result.overflow += part.overflow
                            result.pruned += part.pruned
                            historyCommittedBatches += 1
                            step()
                        }
                        outcome.history = { status: 'done', result }
                    } else if (block === 'vocabulary' && file.vocabulary) {
                        const result: VocabularyImportResult = { added: 0, updated: 0, skipped: 0, overflow: 0 }
                        vocabularyPartial = result
                        for (const batch of chunks(file.vocabulary)) {
                            if (!current()) return
                            const part = await clients.backup.importVocabulary(batch)
                            if (!current()) return
                            result.added += part.added
                            result.updated += part.updated
                            result.skipped += part.skipped
                            result.overflow += part.overflow
                            vocabularyCommittedBatches += 1
                            step()
                        }
                        outcome.vocabulary = { status: 'done', result }
                    }
                    publish()
                } catch (reason) {
                    // Each batch is atomic. Earlier committed batches remain; later batches and blocks are not attempted.
                    if (block === 'history') {
                        outcome.history = { status: 'failed', failure: reason ?? new Error('import failed'), ...(historyCommittedBatches > 0 && historyPartial ? { partial: { ...historyPartial } } : {}) }
                    } else if (block === 'vocabulary') {
                        outcome.vocabulary = { status: 'failed', failure: reason ?? new Error('import failed'), ...(vocabularyCommittedBatches > 0 && vocabularyPartial ? { partial: { ...vocabularyPartial } } : {}) }
                    } else outcome[block] = { status: 'failed', failure: reason ?? new Error('import failed') }
                    publish()
                    return
                }
            }
            succeeded = true
        } finally {
            if (owns()) {
                busyRef.current = false
                refreshCounts.current?.()
                setImporting(false)
                setImportProgress(undefined)
                report?.complete(succeeded ? 'succeeded' : 'failed')
            }
            lease?.release()
            if (settingsLeaseRef.current === lease) settingsLeaseRef.current = undefined
        }
    }, [clients, importBlocks, loaded, canStart, fromFile, keysLocked])

    return {
        counts, exportBlocks, effectiveExportBlocks, setExportBlock, includeKeys, setIncludeKeys, exporting, exportKind, exportProgress, exported, exportFailure, exportBackup,
        vocabularyExport, exportVocabulary,
        loaded, loadFailure, choosingFile, chooseFile, importBlocks, setImportBlock, importing, importProgress, results, importBackup,
        keyImport: loaded?.file.encryptedKeys ? { selected: importKeys, status: unlock.status, count: unlock.keys.length } : undefined,
        setImportKeys, unlockKeys, keysLocked, missingKeys: prepared?.missing ?? NO_NAMES, movedKeys: prepared?.moved ?? NO_NAMES,
        settingsBusy: options.settingsBusy ?? false,
        scope: options.scope, canStart,
    }
}
