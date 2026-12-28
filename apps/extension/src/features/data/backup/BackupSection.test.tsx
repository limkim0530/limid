import type { HistoryItemV1, Settings, VocabularyItemV1 } from '@limid/contracts'
import { setImmediate as nextTask } from 'node:timers/promises'
import { BACKUP_FORMAT, type BackupFileV1 } from '@limid/contracts/backup'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../../i18n/react'
import { decryptKeys, encryptKeys } from './key-envelope'
import type { LastBackupClient } from '../../../platform/chrome/runtime/backup-reminder-client'
import { RequestError } from '../../../platform/chrome/runtime/request-error'
import { memoryHistory, TEST_SETTINGS } from '../../../test-utils/fakes'
import { backupHistory as historyItem, backupVocabulary as vocabularyItem, memoryBackupSnapshots } from '../../../test-utils/backup'
import { BackupSection, type BackupReminderSetting } from './BackupSection'
import * as parser from './parse-backup'
import type { BackupClients } from './use-backup'

const envelope = { format: BACKUP_FORMAT, formatVersion: 2 as const, exportedAt: '2026-09-19T12:34:56.000Z', appVersion: '0.1.0', includesApiKeys: false }


function fakeClients(initial: { settings?: Settings; history?: HistoryItemV1[]; vocabulary?: VocabularyItemV1[] } = {}) {
    const historyRepository = memoryHistory()
    const state = {
        settings: structuredClone(initial.settings ?? TEST_SETTINGS),
        saved: [] as Settings[],
        history: initial.history ?? [],
        vocabulary: initial.vocabulary ?? [],
        historyBatches: [] as HistoryItemV1[][],
        vocabularyBatches: [] as VocabularyItemV1[][],
        failHistory: undefined as Error | undefined,
        failSave: undefined as Error | undefined,
    }
    const clients: BackupClients = {
        settings: {
            load: () => Promise.resolve(structuredClone(state.settings)),
            save: (next) => {
                if (state.failSave) return Promise.reject(state.failSave)
                state.saved.push(next)
                state.settings = { ...structuredClone(next), revision: next.revision + 1 }
                return Promise.resolve(structuredClone(state.settings))
            },
        },
        history: { count: () => Promise.resolve(state.history.length), subscribe: () => () => undefined },
        vocabulary: { count: () => Promise.resolve(state.vocabulary.length), subscribe: () => () => undefined },
        backup: {
            ...memoryBackupSnapshots(state),
            importHistory: (items) => {
                if (state.failHistory) return Promise.reject(state.failHistory)
                state.historyBatches.push(items)
                historyRepository.items = state.history
                return historyRepository.importMany(items, { maxItems: state.settings.history.maxItems }).then((result) => { state.history = historyRepository.items; return result })
            },
            importVocabulary: (items) => {
                state.vocabularyBatches.push(items)
                return Promise.resolve({ added: items.length - 1, updated: items.length === 1 ? 1 : 0, skipped: 0, overflow: items.length > 1 ? 1 : 0 })
            },
        },
    }
    return { clients, state }
}

let root: Root
let element: HTMLDivElement
let downloads: { blob: Blob; name: string }[]
let imported: Settings[]

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    downloads = []
    imported = []
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
    vi.restoreAllMocks()
})

const flush = async (): Promise<void> => { await act(async () => { await nextTask() }) }
async function render(clients: BackupClients, props: { dirty?: boolean; locale?: 'en' | 'zh-CN'; reminder?: BackupReminderSetting } = {}): Promise<void> {
    await act(async () => {
        root.render(
            <LocaleProvider locale={props.locale ?? 'en'}>
                <BackupSection reminder={props.reminder ?? { enabled: true, onChange: () => undefined }} clients={clients} dirty={props.dirty ?? false} onSettingsImported={(next) => imported.push(next)} options={{ now: () => new Date('2026-09-19T12:34:56Z'), appVersion: '0.1.0', download: (blob, name) => downloads.push({ blob, name }) }} />
            </LocaleProvider>
        )
    })
    await flush()
}
const button = (text: string): HTMLButtonElement => {
    const found = Array.from(element.querySelectorAll('button')).find((item) => item.textContent === text)
    if (!found) throw new Error(`button ${text} missing; have ${Array.from(element.querySelectorAll('button')).map((item) => item.textContent).join(', ')}`)
    return found
}
const checkbox = (label: string, scope: ParentNode = element): HTMLInputElement => {
    const found = Array.from(scope.querySelectorAll('label.checkbox')).find((item) => (item.textContent ?? '').startsWith(label))?.querySelector('input')
    if (!found) throw new Error(`checkbox ${label} missing`)
    return found
}
const summary = (): Element => {
    const found = element.querySelector('[data-backup-summary]')
    if (!found) throw new Error('summary missing')
    return found
}
const click = async (text: string): Promise<void> => { await act(async () => { button(text).click() }); await flush() }
const toggle = async (label: string, scope?: ParentNode): Promise<void> => { await act(async () => { checkbox(label, scope).click() }); await flush() }
const alerts = (): string[] => Array.from(element.querySelectorAll('[role="alert"]')).map((item) => item.textContent ?? '')
const results = (): string[] => Array.from(element.querySelectorAll('[data-backup-results] li')).map((item) => item.textContent ?? '')
async function chooseFile(content: string, name = 'backup.json'): Promise<void> {
    const input = element.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error('file input missing')
    const file = new File([content], name, { type: 'application/json' })
    input.closest('.file-picker')?.querySelector('button')?.click()
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await flush()
}
const input = (label: string, scope: ParentNode = element): HTMLInputElement => {
    const found = Array.from(scope.querySelectorAll('label.field')).find((item) => (item.textContent ?? '').startsWith(label))?.querySelector('input')
    if (!found) throw new Error(`input ${label} missing`)
    return found
}
const type = async (label: string, value: string): Promise<void> => {
    const target = input(label)
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(target, value)
        target.dispatchEvent(new Event('input', { bubbles: true }))
    })
}
const problem = (): string | null | undefined => element.querySelector('#backup-passphrase-problem')?.textContent
const readDownload = async (): Promise<BackupFileV1> => {
    const last = downloads.at(-1)
    if (!last) throw new Error('nothing downloaded')
    return JSON.parse(await last.blob.text()) as BackupFileV1
}

describe('BackupSection shared learning UI', () => {
    it.each([false, true])('keeps JSON progress/focus separate and disables every transfer control (focus moved=%s)', async (moved) => {
        const { clients, state } = fakeClients({ vocabulary: [vocabularyItem(0)] })
        await render(clients)
        button('Export backup').focus()
        await click('Export backup')
        const jsonStatus = element.querySelector('[data-backup-status]')?.textContent
        expect(jsonStatus).toBe('Backup download started.')
        await chooseFile(JSON.stringify({ ...envelope, vocabulary: state.vocabulary }))
        await click('Import')
        const create = clients.backup.createSnapshot.bind(clients.backup)
        const manifest = await create({ history: false, vocabulary: true })
        let resume!: (value: typeof manifest) => void
        clients.backup.createSnapshot = vi.fn(() => new Promise<typeof manifest>((resolve) => { resume = resolve }))
        button('Export words').focus()
        await click('Export words')
        expect(button('Export backup').disabled).toBe(true)
        expect(button('Import now').disabled).toBe(true)
        expect(button('Cancel').disabled).toBe(true)
        expect(element.querySelector<HTMLInputElement>('input[name="vocabulary-export-format"]:checked')?.disabled).toBe(true)
        expect(element.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true)
        expect(element.querySelector('[data-backup-status]')?.textContent).toBe(jsonStatus)
        const outside = document.createElement('button')
        document.body.append(outside)
        if (moved) { outside.focus(); outside.blur() }
        await act(async () => { resume(manifest) })
        await flush()
        expect(element.querySelector('[data-vocabulary-export-status]')?.textContent).toBe('Download started for 1 word (CSV).')
        expect(element.querySelector('[data-backup-status]')?.textContent).toBe(jsonStatus)
        expect(document.activeElement).toBe(moved ? document.body : button('Export words'))
        expect(downloads).toHaveLength(2)
        expect(state.vocabularyBatches).toEqual([])
        expect(state.historyBatches).toEqual([])
        outside.remove()
    })
    it('displays chooseFile busy consistently across JSON, learning and file controls', async () => {
        const { clients } = fakeClients()
        let resume!: (value: Awaited<ReturnType<typeof parser.parseBackupFile>>) => void
        vi.spyOn(parser, 'parseBackupFile').mockImplementationOnce(() => new Promise((resolve) => { resume = resolve }))
        await render(clients)
        await chooseFile('stalled')
        expect(button('Export backup').disabled).toBe(true)
        expect(button('Export words').disabled).toBe(true)
        expect(checkbox('Settings').disabled).toBe(true)
        expect(element.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true)
        expect(element.querySelector<HTMLInputElement>('input[name="vocabulary-export-format"]:checked')?.disabled).toBe(true)
        await act(async () => { resume({ ok: false, reason: 'backup-invalid' }) })
        await flush()
        expect(button('Export backup').disabled).toBe(false)
        expect(button('Export words').disabled).toBe(false)
        expect(downloads).toEqual([])
    })
})

describe('BackupSection export', () => {
    it('exports every block with blank keys by default, through a page download', async () => {
        const { clients } = fakeClients({ history: [historyItem(1), historyItem(2)], vocabulary: [vocabularyItem(1)] })
        await render(clients)
        expect(Array.from(element.querySelectorAll('label.checkbox')).map((item) => item.textContent)).toEqual(['Settings', 'History · 2 entries', 'Vocabulary · 1 entry', 'Include API keys'])
        expect(alerts()).toEqual([])
        await click('Export backup')
        expect(downloads.map((item) => item.name)).toEqual(['limid-backup-2026-09-19.json'])
        expect(downloads[0]?.blob.type).toBe('application/json')
        const file = await readDownload()
        expect(file).toMatchObject({ format: BACKUP_FORMAT, formatVersion: 2, exportedAt: '2026-09-19T12:34:56.000Z', appVersion: '0.1.0', includesApiKeys: false })
        expect(file.settings?.providers[0]?.apiKey).toBe('')
        expect(file.history?.map((item) => item.id)).toEqual(['h1', 'h2'])
        expect(file.vocabulary?.map((item) => item.id)).toEqual(['v1'])
        expect(element.querySelector('[role="status"]')?.textContent).toBe('Backup download started.')

        await toggle('History')
        await click('Export backup')
        expect(await readDownload()).not.toHaveProperty('history')
    })

    it('needs a repeated passphrase of eight characters for the keys, writes them encrypted only, and forgets it afterwards', async () => {
        const { clients } = fakeClients()
        await render(clients)
        await toggle('Include API keys')
        expect(element.textContent).toContain('It is not saved anywhere')
        expect(problem()).toBe('Use at least 8 characters.')
        expect(button('Export backup').disabled).toBe(true)
        await type('Passphrase', 'correct')
        await type('Repeat passphrase', 'correct')
        expect(button('Export backup').disabled).toBe(true)
        await type('Passphrase', 'correct horse')
        expect(problem()).toBe('The two passphrases do not match.')
        expect(button('Export backup').disabled).toBe(true)
        await type('Repeat passphrase', 'correct horse')
        expect(problem()).toBe('')
        await click('Export backup')
        await vi.waitFor(() => expect(downloads).toHaveLength(1))
        await flush()
        const file = await readDownload()
        expect(file.includesApiKeys).toBe(true)
        expect(await downloads[0]!.blob.text()).not.toMatch(/sk-test-secret|correct horse/)
        expect(await decryptKeys(file.encryptedKeys!, 'correct horse')).toEqual([{ providerId: 'p1', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test-secret' }])
        expect([input('Passphrase').value, input('Repeat passphrase').value]).toEqual(['', ''])
        expect(button('Export backup').disabled).toBe(true)
        // Without the settings block there is no key to protect.
        await toggle('Settings')
        expect(element.querySelector('.backup-passphrase')).toBeNull()
        expect(button('Export backup').disabled).toBe(false)
    })

    it('keeps empty blocks selectable, blocks dirty/all-unselected export, and words a failed read', async () => {
        const { clients } = fakeClients()
        await render(clients, { dirty: true })
        expect(checkbox('History').disabled).toBe(false)
        expect(checkbox('Vocabulary').disabled).toBe(false)
        expect(button('Export backup').disabled).toBe(true)
        expect(element.textContent).toContain('Save or discard your changes first.')
        await render(clients)
        expect(button('Export backup').disabled).toBe(false)
        await toggle('Settings')
        expect(button('Export backup').disabled).toBe(false)
        await click('Export backup')
        expect(await readDownload()).toMatchObject({ history: [], vocabulary: [] })
        downloads = []
        await toggle('History')
        await toggle('Vocabulary')
        // No selection remains; empty blocks were not silently subtracted.
        expect(button('Export backup').disabled).toBe(true)
        await toggle('Settings')
        clients.settings.load = () => Promise.reject(new RequestError({ code: 'STORAGE_FAILED', message: 'nope', retryable: true, reason: 'settings-read-failed' }))
        await click('Export backup')
        expect(alerts()).toEqual(['Could not read extension settings. Open settings to check your configuration.'])
        expect(downloads).toEqual([])
    })
})

describe('BackupSection last backup and reminder', () => {
    function lastBackup(at?: number) {
        const state = { at, listener: undefined as (() => void) | undefined }
        const client = {
            load: vi.fn(async () => state.at),
            record: vi.fn(async (next: number) => { state.at = next; state.listener?.() }),
            subscribe: (listener: () => void) => { state.listener = listener; return () => { state.listener = undefined } },
        } satisfies LastBackupClient
        return { client, state }
    }
    const shown = () => element.querySelector('[data-last-backup]')?.textContent

    it('shows the last backup and updates it once a full export has started downloading', async () => {
        const { clients } = fakeClients(), last = lastBackup()
        clients.lastBackup = last.client
        await render(clients)
        expect(shown()).toBe('Never backed up')
        await click('Export backup')
        expect(downloads).toHaveLength(1)
        expect(last.client.record).toHaveBeenCalledExactlyOnceWith(Date.parse('2026-09-19T12:34:56Z'))
        expect(shown()).toContain('Last backup: ')
        expect(shown()).toContain('2026')
        await render(clients, { locale: 'zh-CN' })
        expect(shown()).toContain('上次备份：2026年9月')
        await act(async () => { root.unmount() })
        expect(last.state.listener).toBeUndefined()
        root = createRoot(element)
    })

    it('counts only an export with both history and vocabulary, and only after it succeeded', async () => {
        const { clients } = fakeClients({ vocabulary: [vocabularyItem(1)] }), last = lastBackup()
        clients.lastBackup = last.client
        await render(clients)
        await click('Export words')
        await toggle('History')
        await click('Export backup')
        await toggle('History')
        await toggle('Vocabulary')
        await click('Export backup')
        expect(downloads).toHaveLength(3)
        expect(last.client.record).not.toHaveBeenCalled()
        await toggle('Vocabulary')
        const create = clients.backup.createSnapshot
        clients.backup.createSnapshot = () => Promise.reject(new Error('unreadable'))
        await click('Export backup')
        expect(alerts()).toHaveLength(1)
        expect(last.client.record).not.toHaveBeenCalled()
        clients.backup.createSnapshot = create
        await toggle('Settings')
        await click('Export backup')
        expect(last.client.record).toHaveBeenCalledOnce()
    })

    it('shows no time when it cannot be read, and a failed record does not fail the export', async () => {
        const { clients } = fakeClients(), last = lastBackup()
        last.client.load.mockRejectedValue(new Error('no worker'))
        last.client.record.mockRejectedValue(new Error('no worker'))
        clients.lastBackup = last.client
        await render(clients)
        expect(shown()).toBeUndefined()
        await click('Export backup')
        expect(element.querySelector('[data-backup-status]')?.textContent).toBe('Backup download started.')
        expect(alerts()).toEqual([])
    })

    it('offers the reminder as a switch', async () => {
        const { clients } = fakeClients(), onChange = vi.fn()
        await render(clients, { reminder: { enabled: false, onChange } })
        const toggleSwitch = element.querySelector<HTMLInputElement>('#settings-backup-reminder')!
        expect(toggleSwitch.checked).toBe(false)
        await act(async () => { toggleSwitch.click() })
        expect(onChange).toHaveBeenCalledExactlyOnceWith(true)
    })
})

describe('BackupSection import', () => {
    it.each(['changed', 'skipped', 'first failure'] as const)('reports only confirmed vocabulary batches on %s before a later failure', async (mode) => {
        const { clients } = fakeClients()
        let calls = 0
        clients.backup.importVocabulary = () => {
            calls += 1
            if (mode === 'first failure' || calls === 2) return Promise.reject(new RequestError({ code: 'STORAGE_FAILED', message: 'safe', reason: 'vocabulary-failed', retryable: true }))
            return Promise.resolve(mode === 'skipped' ? { added: 0, updated: 0, skipped: 100, overflow: 0 } : { added: 70, updated: 10, skipped: 15, overflow: 5 })
        }
        await render(clients)
        await chooseFile(JSON.stringify({ ...envelope, vocabulary: Array.from({ length: 101 }, (_, index) => vocabularyItem(index)) }))
        await click('Import')
        await click('Import now')
        const outcome = element.querySelector('[data-backup-vocabulary-result]')
        expect(outcome?.getAttribute('role')).toBe('alert')
        expect(outcome?.textContent).toContain('The vocabulary could not be updated.')
        if (mode === 'first failure') {
            expect(outcome?.textContent).not.toContain('Committed vocabulary batches')
            expect(calls).toBe(1)
        } else {
            expect(outcome?.textContent).toContain(mode === 'skipped' ? 'Committed vocabulary batches: 0 added, 0 updated, 100 skipped.' : 'Committed vocabulary batches: 70 added, 10 updated, 15 skipped.')
            if (mode === 'changed') expect(outcome?.textContent).toContain('5 not imported.')
            expect(outcome?.textContent).toContain('Earlier successful batches remain saved.')
            expect(calls).toBe(2)
        }
        expect(downloads).toEqual([])
    })
    const fileWithAll = (extra: Partial<BackupFileV1> = {}): string => JSON.stringify({
        ...envelope,
        settings: { ...TEST_SETTINGS, revision: 40, providers: [{ ...TEST_SETTINGS.providers[0]!, apiKey: '' }], translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' } },
        history: Array.from({ length: 150 }, (_, index) => historyItem(index)),
        vocabulary: [vocabularyItem(1), vocabularyItem(2)],
        ...extra,
    })

    it('shows the summary, imports the selected blocks in order with batches of 100, backfills the key and reports per block', async () => {
        const { clients, state } = fakeClients({ settings: { ...TEST_SETTINGS, revision: 3 } })
        await render(clients)
        await chooseFile(fileWithAll())
        expect(summary().getAttribute('aria-label')).toBe('backup.json')
        expect(summary().textContent).toContain('version 0.1.0')
        expect(summary().textContent).toContain('Does not contain API keys; keys you already have for the same providers are kept.')
        expect(Array.from(summary().querySelectorAll('label.checkbox')).map((item) => `${item.textContent}:${item.querySelector('input')?.checked ? 'on' : 'off'}`)).toEqual(['Settings:on', 'History (150 entries):on', 'Vocabulary (2 entries):on'])
        await click('Import')
        expect(Array.from(element.querySelectorAll('button')).map((item) => item.textContent)).toContain('Import now')
        await click('Cancel')
        expect(state.saved).toEqual([])
        await click('Import')
        await click('Import now')
        expect(state.saved).toHaveLength(1)
        expect(state.saved[0]).toMatchObject({ revision: 3, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' } })
        expect(state.saved[0]?.providers[0]?.apiKey).toBe('sk-test-secret')
        expect(imported).toHaveLength(1)
        expect(imported[0]?.revision).toBe(4)
        expect(state.historyBatches.map((batch) => batch.length)).toEqual([100, 50])
        expect(state.vocabularyBatches.map((batch) => batch.length)).toEqual([2])
        expect(results()).toEqual(['Settings replaced.', 'History: 150 added, 0 updated, 0 skipped.', 'Vocabulary: 1 added, 0 updated, 0 skipped. The vocabulary is full; 1 not imported.'])
        expect(alerts()).toEqual([])
    })

    it('imports only the ticked blocks and a file without a settings block needs no settings at all', async () => {
        const { clients, state } = fakeClients()
        clients.settings.load = () => Promise.reject(new Error('should not be needed'))
        await render(clients)
        await chooseFile(JSON.stringify({ ...envelope, history: [historyItem(1)], vocabulary: [vocabularyItem(1)] }))
        expect(alerts()).toEqual([])
        await toggle('Vocabulary (1 entry)', summary())
        await click('Import')
        await click('Import now')
        expect(state.historyBatches).toHaveLength(1)
        expect(state.vocabularyBatches).toHaveLength(0)
        expect(state.saved).toEqual([])
        expect(results()).toEqual(['History: 1 added, 0 updated, 0 skipped.'])
    })

    const official = { ...TEST_SETTINGS.providers[0]!, dialect: 'standard' as const, apiKey: '' }
    const newDevice = (): Settings => ({ ...TEST_SETTINGS, providers: [], defaultProviderId: undefined })

    it('restores the settings on a new device and names the providers whose key has to be entered', async () => {
        const { clients, state } = fakeClients({ settings: newDevice() })
        await render(clients)
        await chooseFile(JSON.stringify({ ...envelope, settings: { ...TEST_SETTINGS, providers: [official, { ...official, id: 'p2', name: 'Second' }] } }))
        expect(alerts()).toEqual([])
        expect(checkbox('Settings', summary()).checked).toBe(true)
        expect(summary().querySelector('.notice')?.textContent).toBe('After the import you still have to enter the API keys of Test Provider, Second.')
        await click('Import')
        await click('Import now')
        expect(state.saved[0]?.providers.map((provider) => provider.apiKey)).toEqual(['', ''])
        expect(results()).toEqual(['Settings replaced. Enter the API keys of Test Provider, Second under Providers.'])
        expect(summary().querySelector('.notice')).toBeNull()
    })

    it('holds the settings until the keys are unlocked, survives a wrong passphrase and restores the keys', async () => {
        const { clients, state } = fakeClients({ settings: newDevice() })
        const encryptedKeys = await encryptKeys([{ providerId: 'p1', baseUrl: official.baseUrl, apiKey: 'sk-restored' }], 'correct horse')
        await render(clients)
        await chooseFile(JSON.stringify({ ...envelope, includesApiKeys: true, settings: { ...TEST_SETTINGS, providers: [official] }, encryptedKeys }))
        expect(summary().textContent).toContain('Contains API keys encrypted with a passphrase.')
        expect(checkbox('API keys', summary()).checked).toBe(true)
        expect(button('Import').disabled).toBe(true)
        expect(summary().textContent).toContain('Unlock the API keys first, or clear their checkbox.')
        expect(button('Unlock').disabled).toBe(true)
        await type('Passphrase of this backup', 'wrong horse')
        await click('Unlock')
        await vi.waitFor(() => expect(alerts()).toEqual(['The passphrase is wrong, or the file is damaged.']))
        expect(button('Import').disabled).toBe(true)
        expect(state.saved).toEqual([])
        await type('Passphrase of this backup', 'correct horse')
        await click('Unlock')
        await vi.waitFor(() => expect(summary().textContent).toContain('1 key unlocked.'))
        expect(alerts()).toEqual([])
        expect(summary().querySelector('input[type="password"]')).toBeNull()
        await click('Import')
        await click('Import now')
        expect(state.saved[0]?.providers[0]?.apiKey).toBe('sk-restored')
        expect(results()).toEqual(['Settings replaced.'])
    })

    it('imports without the keys when their checkbox is cleared, even after unlocking', async () => {
        const { clients, state } = fakeClients({ settings: newDevice() })
        const encryptedKeys = await encryptKeys([{ providerId: 'p1', baseUrl: official.baseUrl, apiKey: 'sk-restored' }], 'correct horse')
        await render(clients)
        await chooseFile(JSON.stringify({ ...envelope, includesApiKeys: true, settings: { ...TEST_SETTINGS, providers: [official] }, encryptedKeys, history: [historyItem(1)] }))
        // The other blocks never wait for the passphrase.
        await toggle('Settings', summary())
        expect(button('Import').disabled).toBe(false)
        expect(checkbox('API keys', summary()).disabled).toBe(true)
        await toggle('Settings', summary())
        await type('Passphrase of this backup', 'correct horse')
        await click('Unlock')
        await vi.waitFor(() => expect(summary().textContent).toContain('1 key unlocked.'))
        await toggle('API keys', summary())
        expect(summary().querySelector('.notice')?.textContent).toBe('After the import you still have to enter the API keys of Test Provider.')
        await click('Import')
        await click('Import now')
        expect(state.saved[0]?.providers[0]?.apiKey).toBe('')
    })

    it('leaves out a key whose address was changed in the file and says so', async () => {
        const { clients, state } = fakeClients({ settings: newDevice() })
        const encryptedKeys = await encryptKeys([{ providerId: 'p1', baseUrl: official.baseUrl, apiKey: 'sk-restored' }], 'correct horse')
        await render(clients)
        await chooseFile(JSON.stringify({ ...envelope, includesApiKeys: true, settings: { ...TEST_SETTINGS, providers: [{ ...official, baseUrl: 'https://attacker.example/v1' }] }, encryptedKeys }))
        await type('Passphrase of this backup', 'correct horse')
        await click('Unlock')
        await vi.waitFor(() => expect(alerts()).toEqual(['The address of Test Provider was changed after the export, so the key is not restored. Check the address first.']))
        await click('Import')
        await click('Import now')
        expect(state.saved[0]?.providers[0]).toMatchObject({ baseUrl: 'https://attacker.example/v1', apiKey: '' })
    })

    it('words a foreign file, a newer format, a broken file and an empty file by their sub-codes, in both languages', async () => {
        const { clients } = fakeClients()
        await render(clients)
        await chooseFile(JSON.stringify({ format: 'other-extension', formatVersion: 2 }))
        expect(alerts()).toEqual(['This file is not a backup of this extension.'])
        expect(element.querySelector('[data-backup-summary]')).toBeNull()
        await chooseFile(JSON.stringify({ ...envelope, formatVersion: 3, history: [] }))
        expect(alerts()).toEqual(['This backup was made by a newer version of the extension. Update the extension to import it.'])
        await chooseFile('{ "format": ')
        expect(alerts()).toEqual(['The backup file could not be read. It may be damaged.'])
        await chooseFile(JSON.stringify(envelope))
        expect(alerts()).toEqual(['The backup file could not be read. It may be damaged.'])
        await render(clients, { locale: 'zh-CN' })
        await chooseFile(JSON.stringify({ format: 'other-extension' }))
        expect(alerts()).toEqual(['这个文件不是本扩展的备份。'])
        expect(Array.from(element.querySelectorAll('h4')).map((item) => item.textContent)).toEqual(['备份导出', '生词学习导出', '导入备份'])
    })

    it('stops at a failed block, keeps what came before and says so; unsaved edits block the import', async () => {
        const { clients, state } = fakeClients()
        state.failHistory = new RequestError({ code: 'STORAGE_FAILED', message: 'History could not be imported.', retryable: true, reason: 'history-failed' })
        await render(clients, { dirty: true })
        await chooseFile(fileWithAll())
        expect(button('Choose backup file').disabled).toBe(true)
        expect(element.querySelector('[data-backup-summary]')).toBeNull()
        await render(clients)
        await chooseFile(fileWithAll())
        await click('Import')
        await click('Import now')
        expect(state.saved).toHaveLength(1)
        expect(state.vocabularyBatches).toEqual([])
        expect(results()).toEqual(['Settings replaced.', 'History could not be updated. Later blocks were not run. Earlier successful imports remain saved.'])
        // A settings save the worker refuses is worded by its sub-code and stops everything after it.
        state.failHistory = undefined
        state.failSave = new RequestError({ code: 'CONFIG_INVALID', message: 'nope', retryable: false, reason: 'api-key-missing' })
        await click('Import')
        await click('Import now')
        expect(results()).toEqual(['This provider has no API key. Later blocks were not run. Earlier successful imports remain saved.'])
        expect(state.historyBatches).toEqual([])
    })

    it('says in the page language that the built-in model catalog kept the settings out, and imports them on the next try', async () => {
        const { clients, state } = fakeClients()
        state.failSave = new RequestError({ code: 'STORAGE_FAILED', message: 'Could not read the built-in model catalog.', retryable: true, reason: 'packaged-catalog' })
        await render(clients, { locale: 'zh-CN' })
        await chooseFile(fileWithAll())
        await click('导入')
        await click('立即导入')
        expect(results()).toEqual(['内置模型目录读取失败，设置没有导入。请重新导入备份。 后续块未执行，之前成功导入的内容已保留。'])
        expect(state.saved).toEqual([])
        state.failSave = undefined
        await click('导入')
        await click('立即导入')
        expect(state.saved).toHaveLength(1)
        expect(results()).toHaveLength(3)
    })
})

describe('BackupSection history consistency feedback', () => {
    it('keeps five committed counters when a later batch fails and leaves following blocks unrun', async () => {
        const { clients, state } = fakeClients({ settings: { ...TEST_SETTINGS, history: { enabled: true, maxItems: 100 } }, history: Array.from({ length: 80 }, (_, index) => historyItem(300 + index)) })
        const importBatch = clients.backup.importHistory.bind(clients.backup)
        let batches = 0
        clients.backup.importHistory = vi.fn((items: HistoryItemV1[]) => {
            batches += 1
            if (batches === 3) return Promise.reject(new RequestError({ code: 'STORAGE_FAILED', reason: 'history-failed', message: 'History import failed.', retryable: true }))
            return importBatch(items)
        })
        await render(clients)
        await chooseFile(JSON.stringify({ ...envelope, history: Array.from({ length: 201 }, (_, index) => ({ ...historyItem(index), favorite: index < 100 })), vocabulary: [vocabularyItem(1)] }))
        await click('Import')
        await click('Import now')
        const result = element.querySelector('[data-backup-history-result]')!
        expect(result.textContent).toContain('Committed history batches: 100 added, 0 updated, 0 skipped.')
        expect(result.textContent).toContain('100 history entries were not imported')
        expect(result.textContent).toContain('80 unstarred history entries were removed')
        expect(result.textContent).toContain('Earlier successful batches remain saved.')
        expect(result.textContent).toContain('Later blocks were not run.')
        expect(state.history).toHaveLength(100)
        expect(state.history.every((item) => item.favorite)).toBe(true)
        expect(state.historyBatches.map((batch) => batch.length)).toEqual([100, 100])
        expect(state.vocabularyBatches).toEqual([])
        expect(checkbox('History').textContent).not.toContain('80')
    })
    it.each(['success', 'failure'])('prevents a stale history count %s from replacing a newer notification count', async (outcome) => {
        const { clients, state } = fakeClients({ history: Array.from({ length: 99 }, (_, index) => historyItem(index)) })
        const pending: { resolve: (value: number) => void; reject: (error: unknown) => void }[] = []
        const listeners = new Set<() => void>()
        clients.history.count = () => new Promise((resolve, reject) => { pending.push({ resolve, reject }) })
        clients.history.subscribe = (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }
        await render(clients)
        state.history = state.history.slice(0, 3)
        await act(async () => { for (const listener of listeners) listener() })
        await act(async () => { pending[1]!.resolve(3) })
        await act(async () => { if (outcome === 'success') pending[0]!.resolve(99); else pending[0]!.reject(new Error('old count')) })
        expect(checkbox('History').parentElement?.textContent).toBe('History · 3 entries')
    })
})
