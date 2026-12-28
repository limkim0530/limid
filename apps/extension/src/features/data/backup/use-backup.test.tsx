import type { Settings, VocabularyItemV1 } from '@limid/contracts'
import type { EncryptedKeys } from '@limid/contracts/backup'
import type { BackupSnapshotManifest, BackupSnapshotPage } from '@limid/contracts/backup-snapshot'
import { BACKUP_SNAPSHOT_MAX_AGE_MS } from '@limid/contracts/backup-snapshot'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backupHistory, backupVocabulary, memoryBackupSnapshots } from '../../../test-utils/backup'
import { TEST_SETTINGS } from '../../../test-utils/fakes'
import type { BackupClient } from '../../../platform/chrome/runtime/backup-client'
import * as builder from './build-backup'
import * as learningBuilder from './build-vocabulary-export'
import { decryptKeys } from './key-envelope'
import * as parser from './parse-backup'
import { useBackup, type BackupClients, type BackupState, type UseBackupOptions } from './use-backup'

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
function setup(count = 0) {
    const source = { history: Array.from({ length: count }, (_, index) => backupHistory(index)), vocabulary: [] as VocabularyItemV1[] }
    let shownCount = count
    const listeners: (() => void)[] = []
    const clients: BackupClients = {
        settings: { load: vi.fn(() => Promise.resolve(structuredClone(TEST_SETTINGS))), save: vi.fn((value: Settings) => Promise.resolve(value)) },
        history: { count: vi.fn(() => Promise.resolve(shownCount)), subscribe: (listener) => { listeners.push(listener); return () => undefined } },
        vocabulary: { count: vi.fn(() => Promise.resolve(0)), subscribe: () => () => undefined },
        backup: { ...memoryBackupSnapshots(source), importHistory: vi.fn(() => Promise.resolve({ added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 })),
            importVocabulary: vi.fn(() => Promise.resolve({ added: 0, updated: 0, skipped: 0, overflow: 0 })) },
    }
    return { clients, source, showCount: (value: number) => { shownCount = value; for (const listener of listeners) listener() } }
}
let root: Root
let element: HTMLDivElement
let state: BackupState
let download: ReturnType<typeof vi.fn<(blob: Blob, name: string) => void>>
function Harness({ clients, options }: { clients: BackupClients; options: UseBackupOptions }) { state = useBackup(clients, options); return null }
async function render(clients: BackupClients, extra: Partial<UseBackupOptions> = {}) {
    await act(async () => { root.render(<Harness clients={clients} options={{ onSettingsImported: () => undefined, now: () => new Date(0), appVersion: '0.1.0', download, ...extra }} />) })
}
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    download = vi.fn()
})

function setupWords(count = 2) {
    const result = setup(1)
    result.source.vocabulary.push(...Array.from({ length: count }, (_, index) => backupVocabulary(index, { description: `definition ${index}` })))
    return result
}
async function startWords(format: 'csv' | 'anki' = 'csv') {
    let pending!: Promise<void>
    await act(async () => { pending = state.exportVocabulary(format) })
    return { pending }
}
function wordsFile() {
    return new File([JSON.stringify({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: false,
        vocabulary: [backupVocabulary(0)] })], 'words.json', { type: 'application/json' })
}

describe('Settings import coordination', () => {
    const settingsFile = (mixed = false) => new File([JSON.stringify({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: true,
        settings: { ...TEST_SETTINGS, appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }, ...(mixed ? { history: [backupHistory(0)], vocabulary: [backupVocabulary(0)] } : {}) })], 'current-settings.json')

    function lease() {
        let active = true
        return { current: () => active, invalidate: () => { active = false }, release: vi.fn(() => { active = false }) }
    }

    it.each([true, false])('rejects a new Settings import when parent busy is %s or its lease is refused before any import read or write', async (busy) => {
        const { clients } = setup()
        const begin = vi.fn(() => undefined)
        await render(clients, { settingsBusy: busy, beginSettingsImport: begin })
        await act(async () => { await state.chooseFile(settingsFile()) })
        await act(async () => { await state.importBackup() })
        expect(begin).toHaveBeenCalledTimes(busy ? 0 : 1)
        expect(vi.spyOn(clients.settings, 'load')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(clients.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(clients.backup, 'importHistory')).not.toHaveBeenCalled()
        expect(state.importing).toBe(false)
        expect(state.results).toBeUndefined()
    })

    it('does not reserve Settings for database-only imports or exports while parent Settings are busy', async () => {
        const { clients } = setupWords()
        const begin = vi.fn(() => undefined)
        await render(clients, { settingsBusy: true, canExport: true, beginSettingsImport: begin })
        await act(async () => { await state.chooseFile(settingsFile(true)) })
        await act(async () => { state.setImportBlock('settings', false); state.setExportBlock('settings', false) })
        await act(async () => { await state.importBackup(); await state.exportBackup() })
        expect(begin).not.toHaveBeenCalled()
        expect(vi.spyOn(clients.settings, 'load')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(clients.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(clients.backup, 'importHistory')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(clients.backup, 'importVocabulary')).toHaveBeenCalledTimes(1)
        expect(download).toHaveBeenCalledTimes(1)
        expect(state.settingsBusy).toBe(true)
        expect(state.exported).toBe(true)
    })

    it('holds its lease through Settings adoption and later database failure across container and callback rerenders', async () => {
        const { clients } = setupWords()
        const load = deferred<Settings>(), history = deferred<{ added: number; updated: number; skipped: number; overflow: number; pruned: number }>()
        clients.settings.load = vi.fn().mockResolvedValueOnce(TEST_SETTINGS).mockReturnValueOnce(load.promise)
        clients.backup.importHistory = vi.fn(() => history.promise)
        const held = lease(), begin = vi.fn(() => held), adopted = vi.fn(), laterAdopted = vi.fn()
        await render(clients, { beginSettingsImport: begin, onSettingsImported: adopted })
        await act(async () => { await state.chooseFile(settingsFile(true)) })
        let pending!: Promise<void>
        await act(async () => { pending = state.importBackup(); void state.importBackup() })
        expect(begin).toHaveBeenCalledTimes(1)
        await render({ ...clients }, { settingsBusy: true, beginSettingsImport: () => undefined, onSettingsImported: laterAdopted })
        await act(async () => { load.resolve(TEST_SETTINGS) })
        expect(adopted).toHaveBeenCalledTimes(1)
        expect(laterAdopted).not.toHaveBeenCalled()
        expect(held.current()).toBe(true)
        expect(state.importing).toBe(true)
        expect(state.results?.settings?.status).toBe('done')
        await act(async () => { history.reject(new Error('history import failed')); await pending })
        expect(state.results?.settings?.status).toBe('done')
        expect(state.results?.history).toMatchObject({ status: 'failed' })
        expect(state.results?.vocabulary).toEqual({ status: 'not-run' })
        expect(held.release).toHaveBeenCalledTimes(1)
        expect(held.current()).toBe(false)
        expect(state.importing).toBe(false)
    })

    it('releases local busy when its parent lease loses ownership while a Settings read waits', async () => {
        const { clients } = setup()
        const load = deferred<Settings>(), held = lease(), adopted = vi.fn()
        clients.settings.load = vi.fn().mockResolvedValueOnce(TEST_SETTINGS).mockReturnValueOnce(load.promise).mockResolvedValue(TEST_SETTINGS)
        await render(clients, { beginSettingsImport: () => held, onSettingsImported: adopted })
        await act(async () => { await state.chooseFile(settingsFile()) })
        let pending!: Promise<void>
        await act(async () => { pending = state.importBackup() })
        held.invalidate()
        await act(async () => { load.resolve(TEST_SETTINGS); await pending })
        expect(adopted).not.toHaveBeenCalled()
        expect(vi.spyOn(clients.settings, 'save')).not.toHaveBeenCalled()
        expect(state.importing).toBe(false)
        expect(held.release).toHaveBeenCalledTimes(1)
        await act(async () => { await state.chooseFile(settingsFile()) })
        expect(vi.spyOn(clients.settings, 'load')).toHaveBeenCalledTimes(3)
        expect(state.choosingFile).toBe(false)
    })

    it.each([true, false])('releases an old source import promptly and keeps the new import busy through its %s late read', async (success) => {
        const { clients } = setup()
        const oldRead = deferred<Settings>(), newSave = deferred<Settings>(), oldLease = lease(), newLease = lease()
        const oldAdopted = vi.fn(), newAdopted = vi.fn()
        clients.settings.load = vi.fn().mockResolvedValueOnce(TEST_SETTINGS).mockReturnValueOnce(oldRead.promise)
        await render(clients, { beginSettingsImport: () => oldLease, onSettingsImported: oldAdopted })
        await act(async () => { await state.chooseFile(settingsFile()) })
        let pendingOld!: Promise<void>, pendingNew!: Promise<void>
        await act(async () => { pendingOld = state.importBackup() })
        const replacement = { ...clients, settings: { load: vi.fn(async () => TEST_SETTINGS), save: vi.fn(() => newSave.promise) } }
        await render(replacement, { beginSettingsImport: () => newLease, onSettingsImported: newAdopted })
        expect(oldLease.current()).toBe(false)
        await act(async () => { await state.chooseFile(settingsFile()) })
        await act(async () => { pendingNew = state.importBackup() })
        await act(async () => { if (success) oldRead.resolve(TEST_SETTINGS); else oldRead.reject(new Error('old read failed')); await pendingOld })
        expect(oldAdopted).not.toHaveBeenCalled()
        expect(state.importing).toBe(true)
        expect(newLease.release).not.toHaveBeenCalled()
        await act(async () => { newSave.resolve(TEST_SETTINGS); await pendingNew })
        expect(newAdopted).toHaveBeenCalledExactlyOnceWith(TEST_SETTINGS)
        expect(state.importing).toBe(false)
        expect(newLease.release).toHaveBeenCalledTimes(1)
    })
})

describe('current Settings file boundaries', () => {
    it('rejects null and incomplete Settings before a summary, saved settings read or any import, then accepts a valid file', async () => {
        const { clients, source } = setupWords()
        const before = structuredClone(source)
        const load = vi.spyOn(clients.settings, 'load')
        const save = vi.spyOn(clients.settings, 'save')
        const importHistory = vi.spyOn(clients.backup, 'importHistory')
        const importVocabulary = vi.spyOn(clients.backup, 'importVocabulary')
        await render(clients)
        const { history: _history, ...missingHistory } = TEST_SETTINGS
        const { included: _included, ...missingIncluded } = TEST_SETTINGS.sites
        const envelope = { format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: false, history: source.history, vocabulary: source.vocabulary }
        for (const settings of [null, missingHistory, { ...TEST_SETTINGS, sites: missingIncluded }]) {
            await act(async () => { await state.chooseFile(new File([JSON.stringify({ ...envelope, settings })], 'invalid-settings.json')); await state.importBackup() })
            expect(state.loaded).toBeUndefined()
            expect(state.loadFailure).toMatchObject({ error: { reason: 'backup-invalid' } })
            expect(state.importBlocks).toEqual({ settings: false, history: false, vocabulary: false })
            expect(load).not.toHaveBeenCalled()
            expect(save).not.toHaveBeenCalled()
            expect(importHistory).not.toHaveBeenCalled()
            expect(importVocabulary).not.toHaveBeenCalled()
            expect(source).toEqual(before)
        }
        await act(async () => { await state.chooseFile(new File([JSON.stringify({ ...envelope, settings: TEST_SETTINGS })], 'current.json')) })
        expect(state.loadFailure).toBeUndefined()
        expect(state.loaded?.file.settings).toEqual(TEST_SETTINGS)
        expect(clients.settings.load).toHaveBeenCalledTimes(1)
        expect(source).toEqual(before)
    })

    it('does not load unreadable Settings when only the current database blocks are selected for export', async () => {
        const { clients, source } = setupWords()
        clients.settings.load = vi.fn(() => Promise.reject(new Error('Settings unavailable')))
        await render(clients)
        await act(async () => { state.setExportBlock('settings', false) })
        await act(async () => { await state.exportBackup() })
        expect(clients.settings.load).not.toHaveBeenCalled()
        expect(state.exported).toBe(true)
        const blob = download.mock.calls[0]?.[0]
        if (!blob) throw new Error('Missing selected-block download')
        const parsed = JSON.parse(await blob.text()) as Record<string, unknown>
        expect(parsed).not.toHaveProperty('settings')
        expect(parsed.history).toEqual(source.history)
        expect(parsed.vocabulary).toEqual(source.vocabulary)
    })

    it('uses the latest same-id key and revision at Import now without mutating the current-format file', async () => {
        const { clients } = setup()
        const fromFile = { ...structuredClone(TEST_SETTINGS), revision: 17, providers: TEST_SETTINGS.providers.map((provider) => ({ ...provider, apiKey: '' })) }
        const file = new File([JSON.stringify({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: false, settings: fromFile })], 'redacted-current.json')
        const latest = { ...structuredClone(TEST_SETTINGS), revision: 9, providers: TEST_SETTINGS.providers.map((provider) => ({ ...provider, apiKey: 'synthetic-new-key' })) }
        clients.settings.load = vi.fn().mockResolvedValueOnce({ ...TEST_SETTINGS, revision: 3 }).mockResolvedValueOnce(latest)
        const adopted = vi.fn()
        await render(clients, { onSettingsImported: adopted })
        await act(async () => { await state.chooseFile(file) })
        expect(state.importBlocks.settings).toBe(true)
        await act(async () => { await state.importBackup() })
        const expected = { ...fromFile, revision: 9, providers: latest.providers }
        expect(clients.settings.save).toHaveBeenCalledExactlyOnceWith(expected)
        expect(adopted).toHaveBeenCalledExactlyOnceWith(expected)
        expect(clients.settings.load).toHaveBeenCalledTimes(2)
        expect(state.loaded?.file.settings).toEqual(fromFile)
        expect(fromFile.providers[0]?.apiKey).toBe('')
        expect(fromFile.revision).toBe(17)
    })
})

describe('vocabulary export shares the bounded Data operation', () => {
    it.each(['csv', 'anki'] as const)('downloads all current fields as %s despite displayed zero, without loading settings or importing', async (format) => {
        const { clients, source } = setupWords()
        const before = structuredClone(source)
        await render(clients)
        expect(state.counts.vocabulary).toBe(0)
        await act(async () => { await state.exportVocabulary(format) })
        const blob = download.mock.calls[0]![0]
        const delimiter = format === 'csv' ? ',' : '\t'
        expect(Buffer.from(await blob.arrayBuffer()).toString('utf8')).toBe((format === 'csv' ? '\ufeffterm,description\r\n' : '#separator:Tab\r\n#html:false\r\n')
            + `"term 0"${delimiter}"definition 0"\r\n"term 1"${delimiter}"definition 1"\r\n`)
        expect(clients.backup.createSnapshot).toHaveBeenCalledWith({ history: false, vocabulary: true }, expect.any(AbortSignal))
        expect(state.vocabularyExport).toMatchObject({ status: 'download-started', format, count: 2, fileName: download.mock.calls[0]![1] })
        expect(state.exportKind).toBeUndefined()
        expect(state.exporting).toBe(false)
        expect(state.exported).toBe(false)
        expect(state.exportFailure).toBeUndefined()
        expect(vi.spyOn(clients.settings, 'load')).not.toHaveBeenCalled()
        expect(vi.spyOn(clients.settings, 'save')).not.toHaveBeenCalled()
        expect(clients.history.count).toHaveBeenCalledOnce()
        expect(clients.vocabulary.count).toHaveBeenCalledOnce()
        expect(vi.spyOn(clients.backup, 'importHistory')).not.toHaveBeenCalled()
        expect(vi.spyOn(clients.backup, 'importVocabulary')).not.toHaveBeenCalled()
        expect(source).toEqual(before)
    })
    it.each(['csv', 'anki'] as const)('reports a validated empty %s snapshot without constructing any Blob', async (format) => {
        const { clients } = setupWords(0)
        const construct = vi.spyOn(learningBuilder, 'buildVocabularyExportBlob')
        await render(clients)
        await act(async () => { await state.exportVocabulary(format) })
        expect(state.vocabularyExport).toEqual({ status: 'empty', format })
        expect(construct).not.toHaveBeenCalled()
        expect(download).not.toHaveBeenCalled()
        expect(clients.backup.createSnapshot).toHaveBeenCalledOnce()
        expect(clients.backup.releaseSnapshot).toHaveBeenCalledOnce()
    })
    it('freezes format, date, download and rows through dirty/container changes and focus counts', async () => {
        const { clients, source } = setupWords()
        clients.vocabulary.count = vi.fn(() => Promise.reject(new Error('count unavailable')))
        const old = deferred<BackupSnapshotManifest>()
        const manifest = await clients.backup.createSnapshot({ history: false, vocabulary: true })
        clients.backup.createSnapshot = vi.fn(() => old.promise)
        const now = new Date(2026, 10, 14, 23, 59)
        await render(clients, { now: () => now })
        const { pending } = await startWords('anki')
        expect(state.vocabularyExport).toEqual({ status: 'running', format: 'anki', progress: { stage: 'capture' } })
        const laterDownload = vi.fn()
        now.setDate(15)
        source.vocabulary[0]!.description = 'later definition'
        await render({ ...clients }, { now: () => new Date(2030, 0, 1), download: laterDownload, canExport: false })
        await act(async () => { window.dispatchEvent(new Event('focus')); state.setExportBlock('vocabulary', false) })
        expect(state.exporting).toBe(true)
        expect(state.exportKind).toBe('vocabulary')
        old.resolve(manifest)
        await act(async () => { await pending })
        expect(download.mock.calls[0]![1]).toBe('limid-vocabulary-2026-11-14.txt')
        expect(await download.mock.calls[0]![0].text()).not.toContain('later definition')
        expect(laterDownload).not.toHaveBeenCalled()
        expect(clients.backup.createSnapshot).toHaveBeenCalledOnce()
        expect(state.counts.vocabulary).toBeUndefined()
    })
    it.each(['backup', 'vocabulary'] as const)('keeps %s exclusive against the other export, double click, chooseFile and import', async (kind) => {
        const { clients } = setupWords()
        await render(clients)
        await act(async () => { await state.chooseFile(wordsFile()) })
        const loaded = state.loaded
        const gate = deferred<BackupSnapshotManifest>()
        const create = clients.backup.createSnapshot
        clients.backup.createSnapshot = vi.fn(() => gate.promise)
        let pending!: Promise<void>
        await act(async () => {
            pending = kind === 'backup' ? state.exportBackup() : state.exportVocabulary('csv')
            await state.exportBackup()
            await state.exportVocabulary('anki')
            await state.chooseFile(new File(['broken'], 'ignored.json'))
            await state.importBackup()
        })
        expect(state.exportKind).toBe(kind)
        expect(state.exporting).toBe(true)
        expect(state.loaded).toBe(loaded)
        expect(state.loadFailure).toBeUndefined()
        expect(clients.backup.createSnapshot).toHaveBeenCalledOnce()
        expect(vi.spyOn(clients.backup, 'importVocabulary')).not.toHaveBeenCalled()
        gate.resolve(await create({ history: kind === 'backup', vocabulary: true }))
        await act(async () => { await pending })
        expect(download).toHaveBeenCalledOnce()
    })
    it('exposes chooseFile busy until parsing ends, blocks both exports, then permits a new learning export', async () => {
        const { clients } = setupWords()
        const gate = deferred<Awaited<ReturnType<typeof parser.parseBackupFile>>>()
        const parse = vi.spyOn(parser, 'parseBackupFile').mockImplementationOnce(() => gate.promise)
        await render(clients)
        let pending!: Promise<void>
        await act(async () => { pending = state.chooseFile(wordsFile()); await state.exportVocabulary('csv'); await state.exportBackup() })
        expect(state.choosingFile).toBe(true)
        expect(clients.backup.createSnapshot).not.toHaveBeenCalled()
        gate.resolve({ ok: false, reason: 'backup-invalid' })
        await act(async () => { await pending })
        expect(state.choosingFile).toBe(false)
        expect(parse).toHaveBeenCalledOnce()
        await act(async () => { await state.exportVocabulary('csv') })
        expect(download).toHaveBeenCalledOnce()
        expect(state.loadFailure).toMatchObject({ error: { reason: 'backup-invalid' } })
    })
    it('keeps import/confirmed statistics isolated while rejecting exports during the write', async () => {
        const { clients } = setupWords()
        const gate = deferred<{ added: number; updated: number; skipped: number; overflow: number }>()
        clients.backup.importVocabulary = vi.fn(() => gate.promise)
        await render(clients)
        await act(async () => { await state.chooseFile(wordsFile()) })
        let pending!: Promise<void>
        await act(async () => { pending = state.importBackup(); await state.exportVocabulary('csv'); await state.exportBackup() })
        expect(state.importing).toBe(true)
        expect(state.vocabularyExport).toEqual({ status: 'idle' })
        expect(clients.backup.createSnapshot).not.toHaveBeenCalled()
        gate.resolve({ added: 1, updated: 0, skipped: 0, overflow: 0 })
        await act(async () => { await pending })
        const results = state.results
        await act(async () => { await state.exportVocabulary('csv') })
        expect(state.results).toEqual(results)
        expect(state.vocabularyExport.status).toBe('download-started')
    })
    it('does not replace JSON errors/success with learning outcomes and rejects dirty clicks before reading', async () => {
        const { clients } = setupWords()
        clients.settings.load = vi.fn(() => Promise.reject(new Error('JSON settings failed')))
        await render(clients)
        await act(async () => { await state.exportBackup() })
        const jsonFailure = state.exportFailure
        await act(async () => { await state.exportVocabulary('csv') })
        expect(state.exportFailure).toBe(jsonFailure)
        expect(state.exported).toBe(false)
        const learning = state.vocabularyExport
        clients.settings.load = vi.fn(() => Promise.resolve(structuredClone(TEST_SETTINGS)))
        await act(async () => { await state.exportBackup() })
        expect(state.exported).toBe(true)
        expect(state.vocabularyExport).toBe(learning)
        await render(clients, { canExport: false })
        await act(async () => { await state.exportVocabulary('anki') })
        expect(state.vocabularyExport).toBe(learning)
        expect(download).toHaveBeenCalledTimes(2)
    })
    it.each(['create', 'page', 'file', 'download'] as const)('fails safely at %s without a partial download or JSON outcome', async (stage) => {
        const { clients } = setupWords()
        const failure = new Error('private cause')
        if (stage === 'create') clients.backup.createSnapshot = vi.fn(() => Promise.reject(failure))
        if (stage === 'page') clients.backup.readSnapshotPage = vi.fn(() => Promise.reject(failure))
        if (stage === 'file') vi.spyOn(learningBuilder, 'buildVocabularyExportBlob').mockRejectedValueOnce(failure)
        const failedDownload = vi.fn(() => { throw failure })
        await render(clients, stage === 'download' ? { download: failedDownload } : {})
        await act(async () => { await state.exportVocabulary('anki') })
        expect(state.vocabularyExport).toEqual({ status: 'failed', format: 'anki', failure })
        expect(state.exported).toBe(false)
        expect(state.exportFailure).toBeUndefined()
        expect(state.exporting).toBe(false)
        expect(download).not.toHaveBeenCalled()
        expect(clients.backup.releaseSnapshot).toHaveBeenCalledTimes(stage === 'create' ? 0 : 1)
    })
    it.each(['settings', 'history', 'vocabulary', 'backup'] as const)('invalidates replaced %s clients; old create/progress/finally cannot clear a new file operation', async (field) => {
        const { clients } = setupWords()
        const create = clients.backup.createSnapshot
        const late = deferred<BackupSnapshotManifest>()
        clients.backup.createSnapshot = vi.fn(create).mockImplementationOnce(() => late.promise)
        await render(clients)
        const old = await startWords()
        const fresh = setupWords().clients
        await render({ ...clients, [field]: fresh[field] })
        const blob = deferred<Blob>()
        vi.spyOn(learningBuilder, 'buildVocabularyExportBlob').mockImplementationOnce(() => blob.promise)
        const next = await startWords('anki')
        expect(state.vocabularyExport).toEqual({ status: 'running', format: 'anki', progress: { stage: 'file' } })
        const manifest = await create({ history: false, vocabulary: true })
        late.resolve(manifest)
        await act(async () => { await old.pending; await Promise.resolve(); await Promise.resolve() })
        expect(clients.backup.releaseSnapshot).toHaveBeenCalledWith(manifest.token)
        expect(state.exporting).toBe(true)
        expect(state.vocabularyExport.status).toBe('running')
        blob.resolve(new Blob(['complete']))
        await act(async () => { await next.pending })
        expect(state.vocabularyExport.status).toBe('download-started')
        expect(download).toHaveBeenCalledOnce()
    })
    it('cleans StrictMode/unmount owners and ignores an encoder that resolves after abort', async () => {
        const { clients } = setupWords()
        await act(async () => { root.render(<StrictMode><Harness clients={clients} options={{ onSettingsImported: () => undefined, download }} /></StrictMode>) })
        const blob = deferred<Blob>()
        vi.spyOn(learningBuilder, 'buildVocabularyExportBlob').mockImplementationOnce(() => blob.promise)
        const old = await startWords()
        await act(async () => { root.render(null) })
        await render(clients)
        await act(async () => { await state.exportVocabulary('anki') })
        blob.resolve(new Blob(['too late']))
        await act(async () => { await old.pending; await Promise.resolve() })
        expect(download).toHaveBeenCalledOnce()
        expect(state.vocabularyExport).toMatchObject({ status: 'download-started', format: 'anki' })
    })
    it('times out during file preparation, ignores the late Blob and allows a manual retry', async () => {
        vi.useFakeTimers()
        const { clients } = setupWords()
        const blob = deferred<Blob>()
        vi.spyOn(learningBuilder, 'buildVocabularyExportBlob').mockImplementationOnce(() => blob.promise)
        await render(clients)
        const { pending } = await startWords()
        expect(state.vocabularyExport).toMatchObject({ status: 'running', progress: { stage: 'file' } })
        await act(async () => { await vi.advanceTimersByTimeAsync(BACKUP_SNAPSHOT_MAX_AGE_MS); await pending })
        expect(state.vocabularyExport).toMatchObject({ status: 'failed', failure: { error: { reason: 'backup-export-failed' } } })
        expect(state.exporting).toBe(false)
        blob.resolve(new Blob(['late']))
        await flush()
        expect(download).not.toHaveBeenCalled()
        clients.backup.releaseSnapshot = vi.fn(() => Promise.reject(new Error('release failed')))
        await act(async () => { await state.exportVocabulary('anki') })
        expect(state.vocabularyExport.status).toBe('download-started')
        expect(download).toHaveBeenCalledOnce()
    })
})
afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
})
const flush = async () => { await act(async () => { await Promise.resolve() }) }
async function start() { let pending!: Promise<void>; await act(async () => { pending = state.exportBackup() }); return { pending } }
async function file() { const blob = download.mock.calls.at(-1)?.[0]; if (!blob) throw new Error('Missing download'); return JSON.parse(await blob.text()) as Record<string, unknown> }

describe('backup export operation identity and boundaries', () => {
    it('recovers latest counts on focus/visible without replacing an in-flight export or its frozen manifest', async () => {
        const { clients } = setup(1)
        const historyCounts: ReturnType<typeof deferred<number>>[] = []
        const vocabularyCounts: ReturnType<typeof deferred<number>>[] = []
        clients.history.count = vi.fn(() => { const pending = deferred<number>(); historyCounts.push(pending); return pending.promise })
        clients.vocabulary.count = vi.fn(() => { const pending = deferred<number>(); vocabularyCounts.push(pending); return pending.promise })
        const captured = deferred<BackupSnapshotManifest>()
        const create = clients.backup.createSnapshot.bind(clients.backup)
        const frozen = await create({ history: true, vocabulary: true })
        clients.backup.createSnapshot = vi.fn(() => captured.promise)
        await render(clients)
        const { pending } = await start()
        const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
        expect(historyCounts).toHaveLength(2)
        visible.mockReturnValue('visible')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); historyCounts[2]!.resolve(6); vocabularyCounts[2]!.resolve(5) })
        await act(async () => { historyCounts[0]!.resolve(99); vocabularyCounts[0]!.reject(new Error('stale')); historyCounts[1]!.resolve(88); vocabularyCounts[1]!.resolve(88) })
        expect(state.counts).toEqual({ history: 6, vocabulary: 5 })
        expect(state.exporting).toBe(true)
        expect(state.exportProgress).toEqual({ stage: 'capture' })
        expect(clients.backup.createSnapshot).toHaveBeenCalledOnce()
        captured.resolve(frozen)
        await act(async () => { await pending })
        expect((await file()).history).toHaveLength(1)
        expect(download).toHaveBeenCalledOnce()
        expect(vi.spyOn(clients.backup, 'importVocabulary')).not.toHaveBeenCalled()
        await act(async () => { root.render(null) })
        await act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
        expect(historyCounts).toHaveLength(3)
    })
    it('keeps selected zero/unknown counts and captures subsequent additions; settings-only/dirty/no blocks never create a snapshot', async () => {
        const { clients, source } = setup()
        await render(clients)
        expect(state.counts.history).toBe(0)
        source.history.push(backupHistory(1))
        await act(async () => { await state.exportBackup() })
        expect((await file()).history).toHaveLength(1)
        expect((await file()).vocabulary).toEqual([])
        expect(clients.backup.createSnapshot).toHaveBeenCalledWith({ history: true, vocabulary: true }, expect.any(AbortSignal))
        await act(async () => { state.setExportBlock('history', false); state.setExportBlock('vocabulary', false) })
        await act(async () => { await state.exportBackup() })
        expect(clients.backup.createSnapshot).toHaveBeenCalledTimes(1)
        expect(await file()).not.toHaveProperty('history')
        await render(clients, { canExport: false })
        await act(async () => { await state.exportBackup() })
        await act(async () => { state.setExportBlock('settings', false) })
        await render(clients)
        await act(async () => { await state.exportBackup() })
        expect(download).toHaveBeenCalledTimes(2)
    })
    it('freezes selection, saved settings, API keys, date, app version and download callback across container rebuilds', async () => {
        const { clients } = setup(1)
        const capture = deferred<BackupSnapshotManifest>()
        const original = clients.backup.createSnapshot
        const saved = structuredClone(TEST_SETTINGS)
        clients.settings.load = vi.fn(() => Promise.resolve(saved))
        clients.backup.createSnapshot = vi.fn(() => capture.promise)
        await render(clients)
        await act(async () => { state.setIncludeKeys(true) })
        let pending!: Promise<void>
        await act(async () => { pending = state.exportBackup('frozen passphrase') })
        expect(state.exportProgress).toEqual({ stage: 'capture' })
        saved.providers[0]!.apiKey = 'later-key'
        const laterDownload = vi.fn()
        await render({ ...clients }, { now: () => new Date('2030-01-01'), appVersion: '9.9.9', download: laterDownload })
        await act(async () => { state.setIncludeKeys(false); state.setExportBlock('history', false) })
        capture.resolve(await original({ history: true, vocabulary: true }))
        await act(async () => { await pending })
        expect(await file()).toMatchObject({ appVersion: '0.1.0', exportedAt: new Date(0).toISOString(), includesApiKeys: true, settings: { providers: [{ apiKey: '' }] } })
        const { encryptedKeys } = await file() as { encryptedKeys: EncryptedKeys }
        expect(await decryptKeys(encryptedKeys, 'frozen passphrase')).toMatchObject([{ providerId: 'p1', apiKey: 'sk-test-secret' }])
        expect((await file()).history).toHaveLength(1)
        expect(laterDownload).not.toHaveBeenCalled()
        expect(vi.spyOn(clients.settings, 'load')).toHaveBeenCalledTimes(1)
    })
    it('uses fixed manifest progress while live counts change, and never mixes mutable pages', async () => {
        const { clients, source, showCount } = setup(250)
        const delayed = deferred<BackupSnapshotPage>()
        const original = clients.backup.readSnapshotPage
        let waiting!: BackupSnapshotPage
        clients.backup.readSnapshotPage = vi.fn<BackupClient['readSnapshotPage']>(async (token, block, offset, signal) => {
            const page = await original(token, block, offset, signal)
            if (offset === 100) { waiting = page; return delayed.promise }
            return page
        })
        await render(clients)
        const { pending } = await start()
        expect(state.exportProgress).toEqual({ stage: 'transfer', block: 'history', loaded: 100, total: 250 })
        await act(async () => { showCount(500); source.history[150]!.updatedAt = 99_999 })
        expect(state.counts.history).toBe(500)
        expect(state.exportProgress).toEqual({ stage: 'transfer', block: 'history', loaded: 100, total: 250 })
        delayed.resolve(waiting)
        await act(async () => { await pending })
        const data = (await file()).history as { id: string; updatedAt: number }[]
        expect(data).toHaveLength(250)
        expect(new Set(data.map((item) => item.id)).size).toBe(250)
        expect(data.find((item) => item.id === 'h150')?.updatedAt).toBe(9850)
    })
    it.each(['settings', 'history', 'vocabulary', 'backup'] as const)('invalidates a real %s client replacement and shields the later success from old failure/finally', async (field) => {
        const { clients } = setup(1)
        const old = deferred<BackupSnapshotManifest>()
        const original = clients.backup.createSnapshot
        clients.backup.createSnapshot = vi.fn(original).mockImplementationOnce(() => old.promise)
        await render(clients)
        const { pending } = await start()
        const fresh = setup(1).clients
        const replacement = { ...clients, [field]: fresh[field] }
        await render(replacement)
        await act(async () => { await state.exportBackup() })
        expect(state.exported).toBe(true)
        expect(download).toHaveBeenCalledTimes(1)
        old.reject(new Error('old failed after the new success'))
        await act(async () => { await pending; await Promise.resolve() })
        expect(state.exported).toBe(true)
        expect(state.exportFailure).toBeUndefined()
        expect(state.exporting).toBe(false)
        expect(download).toHaveBeenCalledTimes(1)
    })
    it('unmounts and remounts without late download/progress, releasing a late manifest with the old client', async () => {
        const { clients } = setup()
        const delayed = deferred<BackupSnapshotManifest>()
        const original = clients.backup.createSnapshot
        clients.backup.createSnapshot = vi.fn(() => delayed.promise)
        await render(clients)
        const { pending } = await start()
        await act(async () => { root.render(null) })
        const replacement = setup(1).clients
        await render(replacement)
        await act(async () => { await state.exportBackup() })
        const late = await original({ history: true, vocabulary: true })
        delayed.resolve(late)
        await act(async () => { await pending; await Promise.resolve(); await Promise.resolve() })
        expect(clients.backup.releaseSnapshot).toHaveBeenCalledWith(late.token)
        expect(download).toHaveBeenCalledTimes(1)
        expect(state.exported).toBe(true)
    })
    it('checks identity again after file generation, so an ignored abort cannot start a download', async () => {
        const { clients } = setup()
        const delayed = deferred<Blob>()
        vi.spyOn(builder, 'buildBackupBlob').mockImplementationOnce(() => delayed.promise)
        await render(clients)
        const { pending } = await start()
        expect(state.exportProgress).toEqual({ stage: 'file' })
        await act(async () => { root.render(null) })
        delayed.resolve(new Blob(['{}']))
        await act(async () => { await pending; await Promise.resolve() })
        expect(download).not.toHaveBeenCalled()
    })
    it('enforces the five-minute whole-operation deadline while saved settings are stalled, then permits a manual retry', async () => {
        vi.useFakeTimers()
        const { clients } = setup()
        const saved = deferred<Settings>()
        const original = clients.settings.load.bind(clients.settings)
        clients.settings.load = vi.fn(original).mockImplementationOnce(() => saved.promise)
        await render(clients)
        const { pending } = await start()
        await act(async () => { await vi.advanceTimersByTimeAsync(BACKUP_SNAPSHOT_MAX_AGE_MS); await pending })
        expect(state.exportFailure).toMatchObject({ error: { reason: 'backup-export-failed' } })
        expect(state.exporting).toBe(false)
        saved.resolve(structuredClone(TEST_SETTINGS))
        await flush()
        expect(clients.backup.createSnapshot).not.toHaveBeenCalled()
        await act(async () => { await state.exportBackup() })
        expect(download).toHaveBeenCalledTimes(1)
        expect(state.exportFailure).toBeUndefined()
    })
    it('blocks double clicks and file selection during export, and does not reverse success for release failure', async () => {
        const { clients } = setup()
        const saved = deferred<Settings>()
        clients.settings.load = vi.fn(() => saved.promise)
        clients.backup.releaseSnapshot = vi.fn(() => Promise.reject(new Error('release failed')))
        await render(clients)
        const { pending } = await start()
        await act(async () => { await state.exportBackup(); await state.chooseFile(new File(['{}'], 'ignored.json')) })
        expect(vi.spyOn(clients.settings, 'load')).toHaveBeenCalledTimes(1)
        saved.resolve(structuredClone(TEST_SETTINGS))
        await act(async () => { await pending })
        expect(state.exported).toBe(true)
        expect(state.loadFailure).toBeUndefined()
        expect(state.exportFailure).toBeUndefined()
        expect(download).toHaveBeenCalledTimes(1)
    })
})
