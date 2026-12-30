import { choosePageControl, readPageControlOptions } from '../../test-utils/page-controls'
import { setImmediate as nextTask } from 'node:timers/promises'
import { DEFAULT_SETTINGS, type HistoryImportResult, type Settings } from '@limid/contracts'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/options/App'
import { SpeechError } from '../../platform/web-speech/web-speech-synthesizer'
import { recordingSpeech } from '../../test-utils/speech'
import { optionsMessages } from '../../i18n/messages/options'
import { backupHistory, backupVocabulary, memoryBackupSnapshots } from '../../test-utils/backup'
import { TEST_CATALOG, TEST_PACKAGED_CATALOG, TEST_SETTINGS } from '../../test-utils/fakes'
import { changeNativeOptionsChoice, chooseGeneralGroup, isVisibleOptionsNode, nativeOptionsControl } from '../../test-utils/options-navigation'
import { GENERAL_GROUPS, type GeneralGroup } from './general-groups'

function deferred<T>() {
    let resolve!: (value: T) => void, reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
let root: Root, element: HTMLDivElement, props: AppProps, stored: Settings, listeners: Set<() => void>
let rows: { history: ReturnType<typeof backupHistory>[]; vocabulary: ReturnType<typeof backupVocabulary>[] }
const original = (): Settings => ({ ...structuredClone(TEST_SETTINGS), appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null },
    speech: { rate: 1, voices: [{ language: 'en', voiceURI: 'test-voice' }] } })
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    stored = original()
    listeners = new Set()
    rows = { history: [backupHistory(0)], vocabulary: [backupVocabulary(0)] }
    props = {
        settings: {
            load: vi.fn(async () => structuredClone(stored)),
            save: vi.fn(async (next: Settings) => { stored = { ...structuredClone(next), revision: next.revision + 1 }; return structuredClone(stored) }),
            reset: vi.fn(async () => { stored = structuredClone(DEFAULT_SETTINGS); return structuredClone(stored) }),
            subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
        },
        catalog: { load: async () => undefined, save: async () => undefined, clear: async () => undefined },
        packagedCatalog: TEST_PACKAGED_CATALOG,
        modelsClient: { discover: vi.fn(async () => ({ modelIds: [], truncated: false })) },
        connectionTest: { test: vi.fn(() => ({ requestId: 'test', cancel: vi.fn() })), dispose: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: vi.fn(async () => ({ count: rows.history.length, favoriteCount: 0 })), count: vi.fn(async () => rows.history.length),
            setFavorite: vi.fn(), remove: vi.fn(), clear: vi.fn(async () => { rows.history = [] }), subscribe: () => () => undefined },
        vocabulary: { lookup: async () => undefined, collect: vi.fn(), sample: async () => [], generationWords: async () => [], review: async () => undefined, forget: vi.fn(),
            list: async () => ({ items: [], truncated: false }), count: vi.fn(async () => rows.vocabulary.length), clear: vi.fn(async () => { rows.vocabulary = [] }), subscribe: () => () => undefined },
        backup: { ...memoryBackupSnapshots(rows), importHistory: vi.fn(async () => ({ added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 })),
            importVocabulary: vi.fn(async () => ({ added: 1, updated: 0, skipped: 0, overflow: 0 })) },
        backupOptions: { now: () => new Date(0), appVersion: '0.1.0', download: vi.fn() },
        speech: { available: true, voices: vi.fn(async () => [{ voiceURI: 'test-voice', name: 'Test voice', lang: 'en-US', default: true, localService: true }]), cancel: vi.fn(), speak: vi.fn(async () => undefined) },
        createId: () => 'new-id', uiLanguage: 'en',
    }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove(); vi.restoreAllMocks() })
const render = async (strict = false) => { await act(async () => { root.render(strict ? <StrictMode><App {...props} /></StrictMode> : <App {...props} />) }) }
/** The lines of the problem card; undefined while there is none. */
const problems = () => { const lines = [...element.querySelectorAll('.settings-problem li')].map(node => node.textContent); return lines.length ? lines : undefined }
const described = (target: HTMLElement) => document.getElementById(target.getAttribute('aria-describedby') ?? '')?.textContent
const flush = async () => { await act(async () => { await nextTask() }) }
const group = (key: GeneralGroup) => chooseGeneralGroup(element, key)
const panel = (key: GeneralGroup) => element.querySelector<HTMLElement>(`[data-general-panel="${key}"]`)
const navigationButton = (key: GeneralGroup) => element.querySelector<HTMLButtonElement>(`[data-settings-destination="${key}"]`)!
const selected = () => element.querySelector('.settings-nav-wide [aria-current="page"]')?.getAttribute('data-settings-destination')
function button(text: string, scope: ParentNode = element): HTMLButtonElement {
    const found = [...scope.querySelectorAll('button')].find(node => isVisibleOptionsNode(node) && (node.getAttribute('aria-label') ?? node.textContent?.trim()) === text)
    if (!found) throw new Error('Missing visible button: ' + text)
    return found
}
const click = async (text: string, scope?: ParentNode) => { await act(async () => { const target = button(text, scope); target.focus(); target.click() }) }
const open = (key: GeneralGroup = 'translation') => group(key)
function field(label: string): HTMLInputElement | HTMLButtonElement {
    const found = nativeOptionsControl(element, label) as HTMLInputElement | HTMLButtonElement | undefined
    if (!found) throw new Error('Missing visible field: ' + label)
    return found
}
async function change(label: string, value: string) {
    const target = field(label)
    await act(async () => {
        changeNativeOptionsChoice(target, value)
    })
}
function box(label: string, scope: ParentNode = element): HTMLInputElement {
    const found = nativeOptionsControl(scope, label) as HTMLInputElement | undefined
    if (!found) throw new Error('Missing visible checkbox: ' + label)
    return found
}
const toggle = async (label: string, scope?: ParentNode) => { await act(async () => { box(label, scope).click() }) }
const notify = async () => { await act(async () => { for (const listener of listeners) listener() }) }
const transfer = () => element.querySelector('[data-backup-segment="export"]')!
const summary = () => element.querySelector('[data-backup-summary]')
const notices = () => element.querySelector('[data-general-activity]')?.textContent ?? ''
const voiceRows = () => [...panel('speech')!.querySelectorAll<HTMLElement>('.voice-row')]
const previewButton = (row: HTMLElement) => row.querySelector<HTMLButtonElement>('.voice-actions > button')!
function prepareVoicePreviews() {
    stored.speech = { rate: 1.25, voices: [{ language: 'en', voiceURI: 'english' }, { language: 'zh-Hans', voiceURI: 'chinese' }] }
    const recording = recordingSpeech()
    props.speech = { ...recording.synthesizer, voices: async () => [
        { voiceURI: 'english', name: 'English voice', lang: 'en-US', default: true, localService: true },
        { voiceURI: 'chinese', name: 'Chinese voice', lang: 'zh-CN', default: true, localService: true },
        { voiceURI: 'chinese-other', name: 'Other Chinese voice', lang: 'zh-CN', default: false, localService: true },
    ] }
    return recording
}
const downloaded = () => vi.mocked(props.backupOptions!.download!).mock.calls
function backupFile(settings = stored, dataOnly = false) {
    return new File([JSON.stringify({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: true,
        ...(dataOnly ? {} : { settings }), history: [backupHistory(4)], vocabulary: [backupVocabulary(4)] })], 'current.json')
}
async function file(value = backupFile()) {
    await act(async () => {
        const target = element.querySelector<HTMLInputElement>('[data-backup-segment="import"] input[type="file"]')!
        target.closest('.file-picker')?.querySelector('button')?.click()
        Object.defineProperty(target, 'files', { configurable: true, value: [value] })
        target.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
}
function holdExport() {
    const gate = deferred<undefined>()
    const read = props.backup.readSnapshotPage
    let signal: AbortSignal | undefined
    props.backup.readSnapshotPage = vi.fn<AppProps['backup']['readSnapshotPage']>(async (...args) => { signal = args[3]; const page = await read(...args); await gate.promise; return page })
    return { gate, signal: () => signal, restore: () => { props.backup.readSnapshotPage = read } }
}

describe('Online voices and the agreement to send data', () => {
    it('marks the voices that send the text away, and puts those on this device first', async () => {
        prepareVoicePreviews()
        props.speech = { ...props.speech, voices: async () => [
            { voiceURI: 'cloud', name: 'Cloud voice', lang: 'en-US', default: false, localService: false },
            { voiceURI: 'english', name: 'English voice', lang: 'en-US', default: true, localService: true },
        ] }
        await render(); await open('speech')
        expect(readPageControlOptions(voiceRows()[0]!.querySelectorAll<HTMLButtonElement>('.ui-select-trigger, [role="combobox"]')[1]!)).toEqual(['English voice (en-US)', 'Cloud voice (en-US) · Online'])
    })
    it('offers to withdraw on the Privacy page, and warns while something is unsaved', async () => {
        const set = vi.fn(async () => false)
        props.consent = { load: async () => true, set, subscribe: () => () => undefined }
        await render(); await open('data'); await toggle('Backup reminder'); await open('privacy')
        await click('Withdraw')
        expect(panel('privacy')?.textContent).toContain('Your unsaved changes will be lost.')
        await click('Withdraw now')
        expect(set).toHaveBeenCalledExactlyOnceWith(false)
    })
})

describe('Backup reminder switch', () => {
    it('is on without a stored field, saves only "off", and switching it back on leaves nothing to save', async () => {
        await render(); await open('data')
        expect(box('Backup reminder').checked).toBe(true)
        await toggle('Backup reminder')
        expect(box('Backup reminder').checked).toBe(false)
        await click('Save changes')
        expect(stored.backupReminder).toBe(false)
        await toggle('Backup reminder')
        await click('Save changes')
        expect(stored).not.toHaveProperty('backupReminder')
        await toggle('Backup reminder')
        expect(button('Save changes').disabled).toBe(false)
        await toggle('Backup reminder')
        expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
    })
})

describe('Context menu switch', () => {
    it('is on without a stored field, saves only "off", and switching it back on removes the field', async () => {
        await render(); await open('selection')
        expect(box('Show Limid in the context menu').checked).toBe(true)
        await toggle('Show Limid in the context menu')
        await click('Save changes')
        expect(stored.contextMenu).toBe(false)
        expect(box('Show Limid in the context menu').checked).toBe(false)
        await toggle('Show Limid in the context menu')
        await click('Save changes')
        expect(stored).not.toHaveProperty('contextMenu')
    })
})

describe('General groups through the actual Options App', () => {
    it('lazily exposes all complete groups, retains their instances and returns to the selected group without writes', async () => {
        await render()
        expect(element.querySelector('.general-page')).toBeNull()
        expect(vi.spyOn(props.speech, 'voices')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.history, 'stats')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.vocabulary, 'count')).not.toHaveBeenCalled()
        await open()
        expect(selected()).toBe('translation')
        expect(element.querySelector('#results-heading')?.closest('[data-general-panel]')?.getAttribute('data-general-panel')).toBe('translation')
        const instances = new Map<GeneralGroup, HTMLElement>()
        for (const key of GENERAL_GROUPS) {
            await group(key)
            const current = panel(key)!
            instances.set(key, current)
            expect(isVisibleOptionsNode(current)).toBe(true)
            expect([...element.querySelectorAll('[data-general-panel]')].filter(isVisibleOptionsNode)).toEqual([current])
        }
        expect(element.querySelectorAll('[data-general-panel]')).toHaveLength(GENERAL_GROUPS.length)
        expect(element.querySelectorAll('#data-heading')).toHaveLength(1)
        expect(element.querySelectorAll('#results-heading')).toHaveLength(1)
        await click('Actions'); await group('privacy')
        expect(selected()).toBe('privacy')
        for (const key of GENERAL_GROUPS) { await group(key); expect(panel(key)).toBe(instances.get(key)) }
        expect(button('Save changes').disabled).toBe(true)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.modelsClient, 'discover')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })

    it('merges edits from several groups into the latest draft and saves once', async () => {
        await render(); await open()
        await change('Target language', 'ja')
        await toggle(optionsMessages.en['results.markdown'])
        await group('appearance'); await change('Text size', 'large')
        await group('selection'); await toggle('Also detect selections inside text fields and text areas')
        await group('learning'); await change('Automatic retention target', '1500')
        await group('speech'); await change('Speech rate', '1.5')
        expect(Number(field('Speech rate').style.getPropertyValue('--filled'))).toBeCloseTo(2 / 3)
        await group('translation')
        expect(field('Target language').value).toBe('ja')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await click('Save changes')
        expect(stored).toMatchObject({ translation: { targetLanguage: 'ja' }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { fontSize: 'large' }, selection: { inputControls: false }, history: { maxItems: 1500 }, speech: { rate: 1.5 } })
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(selected()).toBe('translation')
    })

    it('keeps three unadded inputs and their validation while other groups are open', async () => {
        await render(); await open('sites')
        await change('Site to exclude', 'bad pattern')
        await click(optionsMessages.en['sites.add'])
        await change('Site to allow', 'Allow.Example/docs/*')
        await change('Site for preferences', 'Preference.Example/docs/*')
        const message = panel('sites')!.querySelector('[role="alert"]')?.textContent
        expect(message).toBeTruthy()
        await group('appearance'); await click('Actions'); await group('sites')
        expect(field('Site to exclude').value).toBe('bad pattern')
        expect(field('Site to allow').value).toBe('Allow.Example/docs/*')
        expect(field('Site for preferences').value).toBe('Preference.Example/docs/*')
        expect(panel('sites')!.querySelector('[role="alert"]')?.textContent).toBe(message)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })

    it.each(['save', 'reload', 'reset', 'import'] as const)('keeps Data instances, choices and file summary after %s adoption, retiring pending confirmation only', async kind => {
        await render(); await open('data'); await file()
        await toggle('Include API keys', transfer()); await toggle('History', transfer()); await change('Learning file format', 'anki')
        const data = panel('data'), loaded = summary()
        if (kind === 'save' || kind === 'reload') {
            await group('appearance'); await change('Text size', 'large'); await group('reset'); await click('Reset all settings')
            if (kind === 'save') await click('Save changes')
            else { await notify(); await click('Discard edits & load latest') }
        } else if (kind === 'reset') {
            await click('Import'); await group('reset'); await click('Reset all settings'); await click('Reset now')
        } else {
            await click('Import'); await click('Import now')
        }
        expect([...element.querySelectorAll('button')].filter(isVisibleOptionsNode).map(node => node.textContent)).not.toContain('Reset now')
        expect(selected()).toBe(kind === 'import' ? 'data' : 'reset')
        await group('data')
        expect(panel('data')).toBe(data)
        expect(summary()).toBe(loaded)
        expect(field('Learning file format').value).toBe('anki')
        expect(box('Include API keys', transfer()).checked).toBe(true)
        expect(box('History', transfer()).checked).toBe(false)
        expect(panel('data')!.textContent).toContain(optionsMessages.en['backup.keysHint'])
        expect([...element.querySelectorAll('button')].filter(isVisibleOptionsNode).map(node => node.textContent)).not.toContain('Import now')
        expect(downloaded()).toHaveLength(0)
    })

    it('cancels both learning confirmations on new Settings without clearing their counts or re-mounting', async () => {
        await render(); await open('learning')
        await click('Clear history'); await click('Clear vocabulary')
        const learning = panel('learning')
        stored = { ...stored, revision: 1, appearance: { ...stored.appearance, theme: 'dark' } }
        await notify()
        expect(panel('learning')).toBe(learning)
        expect(button('Clear history').disabled).toBe(false)
        expect(button('Clear vocabulary').disabled).toBe(false)
        expect(panel('learning')!.textContent).not.toContain('Delete all entries')
        expect(panel('learning')!.textContent).not.toContain('Delete all words')
        expect(vi.spyOn(props.history, 'clear')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.vocabulary, 'clear')).not.toHaveBeenCalled()
    })

    it.each(['history', 'vocabulary', 'reset', 'import'] as const)('cancels unexecuted %s confirmation on group and top-level departures', async kind => {
        const page = kind === 'import' ? 'data' : kind === 'reset' ? 'reset' : 'learning'
        await render(); await open(page)
        if (kind === 'import') await file()
        const start = { history: 'Clear history', vocabulary: 'Clear vocabulary', reset: 'Reset all settings', import: 'Import' }[kind]
        const confirm = { history: 'Delete all entries', vocabulary: 'Delete all words', reset: 'Reset now', import: 'Import now' }[kind]
        for (const top of [false, true]) {
            await click(start)
            expect(button(confirm)).toBeTruthy()
            if (top) await click('Providers')
            else await group('privacy')
            await group(page)
            expect([...element.querySelectorAll('button')].filter(isVisibleOptionsNode).map(node => node.textContent)).not.toContain(confirm)
            expect(button(start).disabled).toBe(false)
        }
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.settings, 'reset')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.history, 'clear')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.vocabulary, 'clear')).not.toHaveBeenCalled()
    })

    it.each(['history', 'vocabulary'] as const)('keeps an issued %s clear alive while hidden and never restores focus after returning', async kind => {
        const gate = deferred<undefined>()
        props[kind].clear = vi.fn(async () => { await gate.promise; rows[kind] = [] })
        await render(); await open('learning'); await click(kind === 'history' ? 'Clear history' : 'Clear vocabulary')
        await click(kind === 'history' ? 'Delete all entries' : 'Delete all words')
        await group('privacy')
        expect(notices()).toBe('')
        await group('learning')
        await act(async () => { (document.activeElement as HTMLElement).blur(); gate.resolve(undefined) })
        await flush()
        expect(document.activeElement).toBe(document.body)
        expect(vi.spyOn(props[kind], 'clear')).toHaveBeenCalledTimes(1)
        expect(panel('learning')!.textContent).toContain(kind === 'history' ? 'History cleared.' : 'Vocabulary cleared.')
    })

    it('aggregates two independent learning operations, reports safe failure outside General, and keeps the detailed results', async () => {
        const history = deferred<undefined>(), vocabulary = deferred<undefined>()
        props.history.clear = vi.fn(async () => { await history.promise; rows.history = [] })
        props.vocabulary.clear = vi.fn(() => vocabulary.promise)
        await render(); await open('learning')
        await click('Clear history'); await click('Delete all entries'); await click('Clear vocabulary'); await click('Delete all words')
        await click('Providers')
        expect(notices()).toBe('')
        await act(async () => { history.resolve(undefined); vocabulary.reject(new Error('private test term should not appear')) })
        await flush()
        expect(notices()).toBe('')
        expect(notices()).not.toContain('private test term')
        expect(notices()).not.toContain('test-voice')
        await group('learning')
        expect(selected()).toBe('learning')
        expect(notices()).toBe('')
        expect(panel('learning')!.textContent).toContain('History cleared.')
        expect(panel('learning')!.querySelector('[role="alert"]')).toBeTruthy()
        expect(navigationButton('learning').textContent).toContain('Needs attention')
        expect(vi.spyOn(props.history, 'clear')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.vocabulary, 'clear')).toHaveBeenCalledTimes(1)
    })

    it.each(['backup', 'anki'] as const)('finishes one %s download and its original release while hidden, with a safe unread result and no focus theft', async kind => {
        const held = holdExport()
        await render(); await open('data')
        if (kind === 'anki') await change('Learning file format', 'anki')
        await click(kind === 'backup' ? 'Export backup' : 'Export words'); await flush()
        expect(held.signal()?.aborted).toBe(false)
        await group('privacy')
        const focused = document.activeElement
        await act(async () => { held.gate.resolve(undefined) }); await flush()
        expect(held.signal()?.aborted).toBe(false)
        expect(downloaded()).toHaveLength(1)
        expect(vi.spyOn(props.backup, 'releaseSnapshot')).toHaveBeenCalledTimes(1)
        expect(document.activeElement).toBe(focused)
        expect(notices()).toBe('')
        expect(navigationButton('data').textContent).toContain('New result')
        await group('data')
        expect(notices()).toBe('')
        expect(navigationButton('data').textContent).not.toContain('New result')
        expect(panel('data')!.textContent).toContain(kind === 'backup' ? 'Backup download started.' : 'Download started for 1 word (Anki).')
        expect(downloaded()).toHaveLength(1)
    })

    it('preserves a file read completed outside General and only imports after a new explicit confirmation', async () => {
        const read = deferred<string>()
        const current = backupFile()
        Object.defineProperty(current, 'text', { value: () => read.promise })
        await render(); await open('data'); await file(current); await click('Actions')
        expect(notices()).toBe('')
        await act(async () => { read.resolve(await backupFile().text()) }); await flush()
        expect(notices()).toBe('')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await group('data')
        expect(summary()?.getAttribute('aria-label')).toBe('current.json')
        await click('Import'); await group('privacy'); await group('data')
        expect(button('Import').disabled).toBe(false)
        await click('Import'); await click('Import now')
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
    })

    it('keeps a data-only import and partial results alive outside General without a Settings lease or repeated batches', async () => {
        const gate = deferred<HistoryImportResult>()
        props.backup.importHistory = vi.fn().mockResolvedValueOnce({ added: 100, updated: 0, skipped: 0, overflow: 0, pruned: 0 }).mockReturnValueOnce(gate.promise)
        const partial = new File([JSON.stringify({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: false,
            history: Array.from({ length: 150 }, (_, index) => backupHistory(index)), vocabulary: [backupVocabulary(4)] })], 'partial.json')
        await render(); await open('data'); await file(partial)
        await click('Import'); await click('Import now'); await group('appearance'); await click('Actions')
        expect(notices()).toBe('')
        await act(async () => { gate.reject(new Error('synthetic import failure')) }); await flush()
        expect(notices()).toBe('')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.backup, 'importHistory')).toHaveBeenCalledTimes(2)
        expect(vi.spyOn(props.backup, 'importHistory').mock.calls.map(([batch]) => batch.length)).toEqual([100, 50])
        expect(vi.spyOn(props.backup, 'importVocabulary')).not.toHaveBeenCalled()
        await group('data')
        expect(element.querySelector('[data-backup-results]')?.textContent).toContain('Later blocks were not run')
        expect(element.querySelector('[data-backup-history-result]')?.textContent).toContain('100 added')
        expect(element.querySelector('[data-backup-history-result]')?.textContent).toContain(optionsMessages.en['import.historyPartial'])
        expect(selected()).toBe('data')
    })

    it('retains a hidden export failure and choices, then makes one manual retry without replaying the old download', async () => {
        const held = holdExport()
        await render(); await open('data'); await toggle('History', transfer()); await click('Export backup'); await flush(); await click('Providers')
        await act(async () => { held.gate.reject(new Error('private filename')) }); await flush()
        expect(notices()).toBe('')
        expect(notices()).not.toContain('private filename')
        expect(downloaded()).toHaveLength(0)
        expect(vi.spyOn(props.backup, 'releaseSnapshot')).toHaveBeenCalledTimes(1)
        await group('data')
        expect(box('History', transfer()).checked).toBe(false)
        expect(transfer().querySelector('[role="alert"]')).toBeTruthy()
        held.restore()
        await click('Export backup'); await flush()
        expect(downloaded()).toHaveLength(1)
        expect(vi.spyOn(props.backup, 'createSnapshot')).toHaveBeenCalledTimes(2)
        expect(vi.spyOn(props.backup, 'releaseSnapshot')).toHaveBeenCalledTimes(2)
    })

    it('does not revive an old export focus ticket after leaving and returning to Data before completion', async () => {
        const held = holdExport()
        await render(); await open('data'); await click('Export backup'); await flush(); await group('privacy'); await group('data')
        await act(async () => { (document.activeElement as HTMLElement).blur(); held.gate.resolve(undefined) }); await flush()
        expect(document.activeElement).toBe(document.body)
        expect(downloaded()).toHaveLength(1)
        expect(transfer().textContent).toContain('Backup download started.')
    })

    it('rechecks the newest same-ID local key for a retained file after Settings adoption and navigation', async () => {
        const incoming = structuredClone(stored)
        incoming.providers[0]!.apiKey = ''
        await render(); await open('data'); await file(backupFile(incoming)); const loaded = summary()
        await group('privacy'); stored = { ...stored, revision: 5, providers: stored.providers.map(provider => ({ ...provider, apiKey: 'local-new' })) }; await notify(); await group('data')
        expect(summary()).toBe(loaded)
        await click('Import'); await click('Import now')
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]![0].providers[0]!.apiKey).toBe('local-new')
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]![0].revision).toBe(5)
        expect(downloaded()).toHaveLength(0)
    })

    it.each([true, false])('ignores an old import %s and its finally while a new source data import is busy', async success => {
        const old = deferred<HistoryImportResult>(), fresh = deferred<HistoryImportResult>()
        props.backup.importHistory = vi.fn(() => old.promise)
        await render(); await open('data'); await file(backupFile(stored, true)); await click('Import'); await click('Import now')
        props = { ...props, backup: { ...props.backup, importHistory: vi.fn(() => fresh.promise) } }
        await render(); await group('data'); await file(backupFile(stored, true)); await click('Import'); await click('Import now')
        await act(async () => { if (success) old.resolve({ added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 }); else old.reject(new Error('retired import')) })
        expect(button('Export backup').disabled).toBe(true)
        expect(element.querySelector('[data-backup-results]')).toBeNull()
        await group('privacy')
        expect(notices()).toBe('')
        await act(async () => { fresh.resolve({ added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 }) }); await flush()
        expect(notices()).toBe('')
        expect(notices()).not.toContain('retired import')
    })

    it.each(['save', 'reload', 'reset', 'import'] as const)('blocks same-tick wide and narrow destination changes under the original %s Settings lease', async kind => {
        const gate = deferred<Settings>()
        const page = kind === 'reset' ? 'reset' : 'data'
        await render(); await open('data'); await file()
        if (kind === 'save' || kind === 'reload') { await group('appearance'); await change('Text size', 'large') }
        await group(page)
        let trigger: HTMLButtonElement
        if (kind === 'save') { props.settings.save = vi.fn(() => gate.promise); trigger = button('Save changes') }
        else if (kind === 'reload') { await notify(); props.settings.load = vi.fn(() => gate.promise); trigger = button('Discard edits & load latest') }
        else if (kind === 'reset') { props.settings.reset = vi.fn(() => gate.promise); await click('Reset all settings'); trigger = button('Reset now') }
        else { props.settings.save = vi.fn(() => gate.promise); await click('Import'); trigger = button('Import now') }
        await act(async () => {
            trigger.click()
            // All four paths reserve before their first await. Import reaches save after its latest-key read.
            navigationButton('privacy').click(); button('Providers').click()
            const picker = element.querySelector<HTMLButtonElement>('[data-settings-picker]')!
            choosePageControl(picker, 'speech')
        })
        expect(selected()).toBe(page)
        expect(navigationButton('privacy').disabled).toBe(true)
        expect(element.querySelector<HTMLButtonElement>('[data-settings-picker]')?.value).toBe(page)
        await act(async () => { gate.resolve({ ...stored, revision: 1 }) }); await flush()
        expect(selected()).toBe(page)
        expect(navigationButton('privacy').disabled).toBe(false)
    })

    it('stops only the current preview on departure; style/adoption and same-group selection keep it, and late failure cannot replace the new preview', async () => {
        const old = deferred<undefined>(), fresh = deferred<undefined>()
        let oldSignal: AbortSignal | undefined
        props.speech.speak = vi.fn().mockImplementationOnce((_request, signal: AbortSignal) => { oldSignal = signal; return old.promise }).mockReturnValueOnce(fresh.promise)
        await render(); await open('speech'); await click('Preview')
        const speech = panel('speech')
        await act(async () => { navigationButton('speech').click(); window.dispatchEvent(new Event('resize')) })
        stored = { ...stored, revision: 1, appearance: { ...stored.appearance, theme: 'dark', language: 'zh-CN' } }
        await notify()
        expect(oldSignal?.aborted).toBe(false)
        expect(panel('speech')).toBe(speech)
        await group('privacy')
        expect(oldSignal?.aborted).toBe(true)
        await group('speech'); await click('试听')
        await act(async () => { old.reject(new SpeechError('unknown')) })
        expect(panel('speech')!.textContent).not.toContain('朗读失败')
        expect(button('停止')).toBeTruthy()
        expect(vi.spyOn(props.speech, 'speak')).toHaveBeenCalledTimes(2)
        await act(async () => { fresh.resolve(undefined) })
        expect(button('试听')).toBeTruthy()
    })

    it.each([false, true])('switches directly between rows in one tick and ignores old preview success=%s', async success => {
        const recording = prepareVoicePreviews()
        await render(); await open('speech')
        const [english, chinese] = voiceRows() as [HTMLElement, HTMLElement]
        await act(async () => { previewButton(english).click(); previewButton(chinese).click() })
        expect(recording.requests.map(value => value.request.language)).toEqual(['en', 'zh-Hans'])
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(recording.requests[1]!.request).toMatchObject({ rate: 1.25, voiceURI: 'chinese', text: '这是 Limid 朗读文本的效果。' })
        expect(previewButton(english).textContent).toBe('Preview'); expect(previewButton(english).getAttribute('aria-pressed')).toBe('false')
        expect(previewButton(chinese).textContent).toBe('Stop'); expect(previewButton(chinese).getAttribute('aria-pressed')).toBe('true')
        expect(panel('speech')!.querySelectorAll('.voice-actions [aria-pressed="true"]')).toHaveLength(1)
        await act(async () => { if (success) recording.requests[0]!.pending.resolve(); else recording.requests[0]!.pending.reject(new SpeechError('network')) })
        expect(previewButton(chinese).textContent).toBe('Stop'); expect(recording.requests[1]!.signal.aborted).toBe(false)
        expect(panel('speech')!.textContent).not.toContain('Could not read')
        await act(async () => { previewButton(chinese).click(); previewButton(english).click() })
        expect(recording.requests).toHaveLength(3); expect(recording.requests[1]!.signal.aborted).toBe(true)
        expect(previewButton(english).textContent).toBe('Stop'); expect(previewButton(chinese).textContent).toBe('Preview')
        await group('privacy'); expect(recording.requests[2]!.signal.aborted).toBe(true)
        await group('speech'); expect(recording.requests).toHaveLength(3)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })

    it.each(['language', 'voice', 'remove'] as const)('stops the active row on %s without automatically starting another sample', async change => {
        const recording = prepareVoicePreviews()
        await render(); await open('speech')
        const chinese = voiceRows()[1]!
        await act(async () => previewButton(chinese).click())
        await act(async () => {
            if (change === 'remove') button('Remove', chinese).click()
            else choosePageControl(nativeOptionsControl(chinese, change === 'language' ? 'Voice language' : 'Voice')!, change === 'language' ? 'ja' : 'chinese-other')
        })
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(panel('speech')!.querySelector('[aria-pressed="true"]')).toBeNull()
        await act(async () => recording.requests[0]!.pending.reject(new SpeechError('network')))
        expect(panel('speech')!.textContent).not.toContain('Could not read')
        expect(recording.requests).toHaveLength(1)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })

    it('retains the actual playing row when an earlier row is deleted, including an unsaved duplicate language', async () => {
        const recording = prepareVoicePreviews()
        await render(); await open('speech')
        await act(async () => previewButton(voiceRows()[1]!).click())
        await act(async () => choosePageControl(nativeOptionsControl(voiceRows()[0]!, 'Voice language')!, 'zh-Hans'))
        expect(voiceRows().map(row => previewButton(row).textContent)).toEqual(['Preview', 'Stop'])
        await click('Remove', voiceRows()[0])
        expect(voiceRows()).toHaveLength(1)
        expect(previewButton(voiceRows()[0]!).getAttribute('aria-pressed')).toBe('true')
        expect(recording.requests[0]!.signal.aborted).toBe(false); expect(recording.requests).toHaveLength(1)
        await click('Remove', voiceRows()[0])
        expect(recording.requests[0]!.signal.aborted).toBe(true)
    })

    it.each(['field', 'add', 'history', 'vocabulary', 'file', 'export', 'reset', 'import', 'preview'] as const)('rejects a same-tick old %s event before React hides the departed group', async kind => {
        await render()
        const key: GeneralGroup = kind === 'field' ? 'appearance' : kind === 'add' ? 'sites' : kind === 'history' || kind === 'vocabulary' ? 'learning' : kind === 'preview' ? 'speech' : kind === 'reset' ? 'reset' : 'data'
        await open(key)
        let event: () => void
        if (kind === 'field') {
            const target = field('Text size')
            event = () => { choosePageControl(target, 'large') }
        } else if (kind === 'add') { await change('Site to exclude', 'new.example'); const target = button(optionsMessages.en['sites.add']); event = () => target.click() }
        else if (kind === 'history' || kind === 'vocabulary') {
            await click(kind === 'history' ? 'Clear history' : 'Clear vocabulary')
            const target = button(kind === 'history' ? 'Delete all entries' : 'Delete all words'); event = () => target.click()
        } else if (kind === 'file') {
            const target = element.querySelector<HTMLInputElement>('[data-backup-segment="import"] input[type="file"]')!
            target.closest('.file-picker')?.querySelector('button')?.click()
            Object.defineProperty(target, 'files', { configurable: true, value: [backupFile()] })
            event = () => { target.dispatchEvent(new Event('change', { bubbles: true })) }
        } else {
            if (kind === 'reset') await click('Reset all settings')
            if (kind === 'import') { await file(); await click('Import') }
            const target = button({ export: 'Export backup', reset: 'Reset now', import: 'Import now', preview: 'Preview' }[kind])
            event = () => target.click()
        }
        await act(async () => { navigationButton('privacy').click(); event() }); await flush()
        expect(selected()).toBe('privacy')
        expect(notices()).toBe('')
        expect(downloaded()).toHaveLength(0)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.settings, 'reset')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.history, 'clear')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.vocabulary, 'clear')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.backup, 'createSnapshot')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.speech, 'speak')).not.toHaveBeenCalled()
        await group(key)
        if (kind === 'field') expect(field('Text size').value).toBe('default')
        if (kind === 'add') expect(field('Site to exclude').value).toBe('new.example')
    })

    it.each(['settings', 'history', 'vocabulary', 'backup', 'speech'] as const)('retires the complete host on actual %s replacement before an old export can complete', async source => {
        const held = holdExport()
        await render(); await open('data'); await file(); await change('Learning file format', 'anki'); await click('Export words'); await flush()
        const retired = panel('data')
        props = { ...props, [source]: { ...props[source] } }
        await render()
        expect(retired?.isConnected).toBe(false)
        expect(selected()).toBe('data')
        expect(held.signal()?.aborted).toBe(true)
        await act(async () => { held.gate.resolve(undefined) }); await flush()
        expect(notices()).toBe('')
        expect(downloaded()).toHaveLength(0)
        await group('data')
        expect(summary()).toBeNull()
        expect(field('Learning file format').value).toBe('csv')
        expect(button('Export words').disabled).toBe(false)
    })

    it('keeps a live export under ordinary container renders, but StrictMode document retirement rejects its late result', async () => {
        const held = holdExport()
        await render(true); await open('data'); await file(); await click('Export backup'); await flush()
        const data = panel('data'), loaded = summary()
        props = { ...props, backupOptions: { ...props.backupOptions } }
        await render(true)
        expect(panel('data')).toBe(data); expect(summary()).toBe(loaded); expect(held.signal()?.aborted).toBe(false)
        await act(async () => { root.unmount() })
        root = createRoot(element)
        await render(true); await open('data')
        await act(async () => { held.gate.resolve(undefined) }); await flush()
        expect(held.signal()?.aborted).toBe(true)
        expect(downloaded()).toHaveLength(0)
        expect(notices()).toBe('')
        expect(button('Export backup').disabled).toBe(false)
    })

    it('retains invalid draft values, marks only displayed issue destinations and leaves the page only on explicit Review', async () => {
        await render(); await open('learning'); await change('Automatic retention target', '50'); await group('appearance')
        await click('Save changes')
        expect(selected()).toBe('appearance')
        expect(navigationButton('learning').textContent).toContain('Check settings')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await click('Review History & vocabulary')
        expect(selected()).toBe('learning')
        expect(document.activeElement).toBe(field('Automatic retention target'))
        expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true')
        expect(described(field('Automatic retention target'))).toBe('Enter 100 or more.')
        expect(field('Automatic retention target').value).toBe('50')
        await change('Automatic retention target', '1000')
        expect(navigationButton('learning').textContent).not.toContain('Check settings')
        expect(problems()).toBeUndefined()
        expect(field('Automatic retention target').hasAttribute('aria-invalid')).toBe(false)
    })

    it('maps a real incomplete provider to the provider editor and focuses what is missing', async () => {
        await render(); await click('Add provider'); await open('privacy'); await click('Save changes')
        expect(selected()).toBe('privacy')
        expect(element.querySelector('[data-settings-issue]')?.getAttribute('data-settings-destination')).toBe('providers')
        await click('Review Providers')
        expect(selected()).toBe('providers')
        expect(document.activeElement).toBe(field('Model ID'))
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
    })

    describe('a Save that finds problems', () => {
        const save = () => vi.spyOn(props.settings, 'save')
        const state = () => element.querySelector('.save-state')?.textContent
        const openModel = async (id: string) => { await act(async () => [...element.querySelectorAll<HTMLButtonElement>('.model-select')].find(node => node.textContent?.includes(id))!.click()) }

        it('goes to the blank model ID of a new provider and says what to enter', async () => {
            await render(); await click('Add provider'); await click('Save changes')
            const input = field('Model ID')
            expect(document.activeElement).toBe(input)
            expect(input.getAttribute('aria-invalid')).toBe('true')
            expect(described(input)).toBe('Enter a model ID.')
            expect(problems()).toEqual(['OpenAI: Enter a model ID.'])
            expect(state()).toBe('Not saved · 1 problem')
            expect(element.querySelector('.settings-content')?.firstElementChild?.classList).toContain('settings-problem')
            expect(save()).not.toHaveBeenCalled()
            await change('Model ID', 'gpt-4.1')
            expect(problems()).toBeUndefined()
            expect(input.hasAttribute('aria-invalid')).toBe(false)
            expect(input.hasAttribute('aria-describedby')).toBe(false)
            expect(state()).toBe('Unsaved changes')
            await click('Save changes')
            expect(stored.providers.at(-1)).toMatchObject({ defaultModelId: 'gpt-4.1', models: [{ id: 'gpt-4.1' }] })
            expect(state()).toBe('Saved')
        })

        it('keeps the other problems when one is fixed, and raises nothing new while typing', async () => {
            await render(); await click('Add provider')
            await change('Provider name', ' '); await change('Base URL', '')
            await click('Save changes')
            expect(document.activeElement).toBe(field('Provider name'))
            expect(problems()).toEqual(['Unnamed provider: Enter a provider name.', 'Unnamed provider: Enter a Base URL.', 'Unnamed provider: Enter a model ID.'])
            expect(state()).toBe('Not saved · 3 problems')
            await change('Provider name', 'Mine')
            expect(problems()).toEqual(['Mine: Enter a Base URL.', 'Mine: Enter a model ID.'])
            await change('Model ID', 'gpt-4.1')
            await change('Provider name', '')
            expect(problems()).toEqual(['Unnamed provider: Enter a Base URL.'])
            await click('Go to the field')
            expect(document.activeElement).toBe(field('Base URL'))
        })

        it('names three problems and counts the rest', async () => {
            await render(); await click('Add provider')
            await change('Provider name', ''); await change('Base URL', '')
            await open('learning'); await change('Automatic retention target', '50')
            await click('Save changes')
            expect(problems()).toHaveLength(3)
            expect(element.querySelector('.settings-problem')?.textContent).toContain('And 1 more.')
            expect(state()).toBe('Not saved · 4 problems')
            // The problem on the page in view comes first, although it is not the first one found.
            expect(document.activeElement).toBe(field('Automatic retention target'))
        })

        it('shows the provider and the model a problem belongs to', async () => {
            await render(); await click('Add provider')
            await change('Model ID', 'gpt-4.1'); await click('Add model'); await openModel('gpt-4.1')
            expect(field('Model ID').value).toBe('gpt-4.1')
            await change('Provider', stored.providers[0]!.id)
            await click('Save changes')
            expect(field('Provider name').value).toBe('OpenAI')
            expect(field('Model ID').value).toBe('')
            expect(document.activeElement).toBe(field('Model ID'))
            // The page is free again: another model can be opened while the problem stays reported.
            await openModel('gpt-4.1')
            expect(field('Model ID').value).toBe('gpt-4.1')
            expect(problems()).toEqual(['OpenAI: Enter a model ID.'])
            expect(field('Model ID').hasAttribute('aria-invalid')).toBe(false)
        })

        it('marks the later one of two equal model IDs', async () => {
            await render(); await click('Add provider')
            await change('Model ID', 'gpt-4.1'); await click('Add model'); await change('Model ID', 'gpt-4.1 ')
            await click('Save changes')
            expect(document.activeElement).toBe(field('Model ID'))
            expect(field('Model ID').value).toBe('gpt-4.1 ')
            expect(problems()).toEqual(['OpenAI: Model IDs must be unique within a provider.'])
        })

        it('saves a model ID pasted with a space after it', async () => {
            await render(); await click('Add provider')
            await change('Model ID', 'gpt-4.1 '); await click('Save changes')
            expect(problems()).toBeUndefined()
            expect(stored.providers.at(-1)).toMatchObject({ defaultModelId: 'gpt-4.1', models: [{ id: 'gpt-4.1' }] })
        })

        it('goes to the wrong prompt of the wrong action', async () => {
            await render(); await click('Actions'); await click('Add action')
            await change('User template', 'no placeholder'); await change('Action', 'translate')
            await click('Save changes')
            expect(document.activeElement).toBe(field('User template'))
            expect(field('User template').value).toBe('no placeholder')
            expect(described(field('User template'))).toBe(optionsMessages.en['issue.user-template-needs-text'])
        })
    })

    describe('image recognition', () => {
        const model = { providerId: 'p9', modelId: 'gemini-3.5-flash-lite' }
        const provider = { ...TEST_SETTINGS.providers[0]!, id: 'p9', name: 'Vision', protocol: 'gemini-generate-content' as const, defaultModelId: model.modelId,
            models: [model.modelId, 'gemma-text', 'unlisted'].map(id => ({ ...TEST_SETTINGS.providers[0]!.models[0]!, id })) }
        const value = (modelId: string) => JSON.stringify(['p9', modelId])
        const problem = () => element.querySelector('#ocr-model-problem')?.textContent
        const method = (name: 'local' | 'model') => element.querySelector<HTMLInputElement>(`input[name="ocr-method"][value="${name}"]`)!
        const rows = () => [...panel('ocr')!.querySelectorAll('.setting-label > :first-child')].map(node => node.textContent)
        const hint = () => element.querySelector('#ocr-method-hint')?.textContent
        beforeEach(() => {
            stored = { ...stored, providers: [...stored.providers, provider] }
            props.catalog = { ...props.catalog, load: async () => ({ ...TEST_CATALOG, catalog: { ...TEST_CATALOG.catalog, entries: [{ ...TEST_CATALOG.catalog.entries[0]!, protocol: provider.protocol, modelPattern: 'gemma-text', imageInput: false }] } }) }
        })

        it('asks for the method first, then only for what that method needs, and keeps the other choice', async () => {
            await render(); await group('ocr')
            expect(method('local').checked).toBe(true)
            expect(rows()).toEqual(['Recognition method', 'Recognition language'])
            expect(hint()).toBe('Recognition runs on this device. Images are never uploaded.')
            await change('Recognition language', 'en')
            await click('Save changes')
            expect(stored.ocr).toEqual({ language: 'en' })
            await act(async () => method('model').click())
            expect(rows()).toEqual(['Recognition method', 'Recognition model'])
            expect(hint()).toBe('The model below reads each area you select. After moving or resizing it, press “Recognize again” to read it once more.')
            await change('Recognition model', value(model.modelId))
            expect(problem()).toBeUndefined()
            await click('Save changes')
            expect(stored.ocr).toEqual({ language: 'en', model, useModel: true })
            await act(async () => method('local').click())
            expect(field('Recognition language').value).toBe('en')
            await click('Save changes')
            expect(stored.ocr).toEqual({ language: 'en', model })
            await act(async () => method('model').click())
            expect(field('Recognition model').value).toBe(value(model.modelId))
        })

        it('never chooses the model itself, and saves only once one is chosen', async () => {
            const save = vi.spyOn(props.settings, 'save')
            await render(); await group('ocr')
            await act(async () => method('model').click())
            const select = field('Recognition model') as HTMLButtonElement
            expect(select.textContent).toBe('Choose a model')
            // Only what can be saved is offered.
            const offered = readPageControlOptions(select)
            expect(offered).toContain(`Vision / ${model.modelId}`)
            expect(offered).not.toContain('Choose a model')
            expect(problem()).toBe('Choose a recognition model.')
            await click('Save changes')
            expect(save).not.toHaveBeenCalled()
            expect(element.querySelector('.settings-recovery [role="alert"]')?.textContent).toContain('Image recognition: Choose a recognition model.')
            expect(navigationButton('ocr').textContent).toContain('Check settings')
            await change('Recognition model', value(model.modelId))
            await click('Save changes')
            expect(stored.ocr).toEqual({ language: 'zh-Hans+en', model, useModel: true })
        })

        it('sends a user without any model to the providers', async () => {
            stored = { ...stored, providers: [], actions: stored.actions.map(action => ({ ...action, overrides: [] })) }
            delete stored.defaultProviderId
            await render(); await group('ocr')
            await act(async () => method('model').click())
            expect(problem()).toBe('No model is set up yet. Add one under Providers first.')
            expect(field('Recognition model').textContent).toBe('Choose a model')
            expect((field('Recognition model') as HTMLButtonElement).disabled).toBe(true)
        })

        it('hints at models that cannot read images or are unknown, and still accepts them', async () => {
            await render(); await group('ocr')
            await act(async () => method('model').click())
            await change('Recognition model', value('gemma-text'))
            expect(field('Recognition model').textContent).toBe('Vision / gemma-text (no images)')
            expect(problem()).toContain('cannot read images')
            await change('Recognition model', value('unlisted'))
            expect(problem()).toContain('does not say whether this model can read images')
            await click('Save changes')
            expect(stored.ocr.model?.modelId).toBe('unlisted')
        })

        it('keeps a deleted model visible until another one is chosen', async () => {
            stored.ocr = { ...stored.ocr, model: { providerId: 'gone', modelId: 'old-model' }, useModel: true }
            await render(); await group('ocr')
            expect(field('Recognition model').textContent).toBe('No longer available: old-model')
            expect(problem()).toContain('This model no longer exists')
            await change('Recognition model', value(model.modelId))
            expect(problem()).toBeUndefined()
            expect(method('model').checked).toBe(true)
        })
    })

    it('renders cross-platform default shortcut keycaps and opens the browser settings for them', async () => {
        const openShortcuts = vi.fn()
        props = { ...props, openShortcuts }
        await render(); await open('shortcuts')
        const rows = [...panel('shortcuts')!.querySelectorAll('.shortcuts-section .setting-row')]
        expect(rows.map(row => [...row.querySelectorAll('kbd')].map(node => node.textContent))).toEqual([
            ['Alt/Option', 'Shift', 'S'],
            ['Alt/Option', 'Shift', 'T'],
            ['Alt/Option', 'Shift', 'O'],
        ])
        await click('Open browser shortcut settings')
        expect(openShortcuts).toHaveBeenCalledOnce()
    })

    it('leads from the reset page to the backup without writing anything', async () => {
        await render(); await open('reset')
        await click('Go to backup')
        expect(selected()).toBe('data')
        expect(document.activeElement).toBe(element.querySelector('[data-settings-heading="data"]'))
        await group('reset'); await click('Reset all settings'); await click('Reset now')
        expect(panel('reset')!.querySelector('[role="status"]')?.textContent).toBe('Settings were reset to their defaults.')
        await group('data'); await group('reset')
        expect(panel('reset')!.querySelector('[role="status"]')).toBeNull()
    })
})
