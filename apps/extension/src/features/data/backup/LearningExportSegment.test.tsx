import { BACKUP_EXPORT_PROBLEMS, backupExportError } from '@limid/contracts/backup-snapshot'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../../i18n/react'
import { RequestError } from '../../../platform/chrome/runtime/request-error'
import { LearningExportSegment } from './LearningExportSegment'
import type { BackupState, VocabularyExportState } from './use-backup'

let root: Root
let element: HTMLDivElement
let state: BackupState
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    state = {
        scope: undefined, canStart: () => true,
        settingsBusy: false,
        counts: { history: 0, vocabulary: undefined }, exportBlocks: { settings: true, history: true, vocabulary: true },
        effectiveExportBlocks: { settings: true, history: true, vocabulary: true }, setExportBlock: vi.fn(), includeKeys: false, setIncludeKeys: vi.fn(),
        exporting: false, exportKind: undefined, exportProgress: undefined, exported: false, exportFailure: undefined, exportBackup: vi.fn(() => Promise.resolve()),
        vocabularyExport: { status: 'idle' }, exportVocabulary: vi.fn(() => Promise.resolve()), choosingFile: false,
        loaded: undefined, loadFailure: undefined, chooseFile: vi.fn(() => Promise.resolve()), importBlocks: { settings: false, history: false, vocabulary: false },
        setImportBlock: vi.fn(), importing: false, importProgress: undefined, results: undefined, importBackup: vi.fn(() => Promise.resolve()),
        keyImport: undefined, setImportKeys: vi.fn(), unlockKeys: vi.fn(() => Promise.resolve()), keysLocked: false, missingKeys: [], movedKeys: [],
    }
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove() })
async function render(dirty = false, locale: 'en' | 'zh-CN' = 'en') {
    await act(async () => { root.render(<LocaleProvider locale={locale}><LearningExportSegment state={state} dirty={dirty} /><button data-outside>Outside</button></LocaleProvider>) })
}
const button = () => element.querySelector<HTMLButtonElement>('[data-backup-segment] button')!
const select = () => element.querySelector<HTMLInputElement>('input[name="vocabulary-export-format"]:checked')!
const status = () => element.querySelector('[role="status"]')?.textContent
async function selectFormat(value: string) { await act(async () => { element.querySelector<HTMLInputElement>(`input[name="vocabulary-export-format"][value="${value}"]`)!.click() }) }
async function outcome(value: VocabularyExportState) { state = { ...state, exporting: false, exportKind: undefined, vocabularyExport: value }; await render() }

describe('LearningExportSegment', () => {
    it.each(['en', 'zh-CN'] as const)('starts with a labelled CSV choice in %s, permits unknown/zero counts and resets on remount', async (locale) => {
        await render(false, locale)
        expect(select().value).toBe('csv')
        expect(select().closest('[role="radiogroup"]')?.getAttribute('aria-label')).toBe(locale === 'en' ? 'Learning file format' : '学习文件格式')
        expect(element.textContent).toContain(locale === 'en' ? 'count unknown' : '条数未知')
        expect(button().disabled).toBe(false)
        state.counts.vocabulary = 0
        await render(false, locale)
        expect(button().disabled).toBe(false)
        await selectFormat('anki')
        expect(element.textContent).toContain('2.1.54')
        expect(element.textContent).toContain('Front')
        await act(async () => { button().click() })
        expect(state.exportVocabulary).toHaveBeenCalledWith('anki')
        await act(async () => { root.render(null) })
        await render(false, locale)
        expect(select().value).toBe('csv')
    })
    it.each(['exporting', 'importing', 'choosingFile'] as const)('disables the format and button throughout %s', async (field) => {
        state[field] = true
        await render()
        expect(button().disabled).toBe(true)
        expect(select().disabled).toBe(true)
        expect(element.querySelector('[data-backup-segment]')?.getAttribute('aria-busy')).toBe('true')
        await act(async () => { button().click() })
        expect(state.exportVocabulary).not.toHaveBeenCalled()
    })
    it('blocks dirty clicks and explains how to enable export', async () => {
        await render(true)
        expect(button().disabled).toBe(true)
        expect(select().disabled).toBe(true)
        expect(element.textContent).toContain('Save or discard your changes first.')
    })
    it('shows learning progress and uses the actual frozen format after the choice changes', async () => {
        state.exporting = true
        state.exportKind = 'vocabulary'
        state.vocabularyExport = { status: 'running', format: 'anki', progress: { stage: 'capture' } }
        await render()
        expect(status()).toBe('Reading vocabulary…')
        state.vocabularyExport = { status: 'running', format: 'anki', progress: { stage: 'transfer', loaded: 100, total: 250 } }
        await render()
        expect(status()).toBe('Reading vocabulary… 100 / 250')
        state.vocabularyExport = { status: 'running', format: 'anki', progress: { stage: 'file' } }
        await render()
        expect(status()).toBe('Preparing learning file…')
        await outcome({ status: 'download-started', format: 'anki', count: 250, fileName: 'words.txt' })
        await selectFormat('csv')
        expect(status()).toBe('Download started for 250 words (Anki).')
        expect(element.querySelector('[role="status"]')?.getAttribute('aria-live')).toBe('polite')
        await outcome({ status: 'empty', format: 'csv' })
        expect(status()).toBe('The vocabulary is empty. No learning file was generated.')
        expect(element.querySelector('[role="alert"]')).toBeNull()
    })
    it.each(BACKUP_EXPORT_PROBLEMS)('maps %s to learning copy without exposing the backup message/token/cause', async (reason) => {
        state.vocabularyExport = { status: 'failed', format: 'csv', failure: new RequestError({ ...backupExportError(reason), message: 'PRIVATE backup token/value' }) }
        await render()
        expect(element.querySelector('[role="alert"]')?.textContent).toBeTruthy()
        expect(element.textContent).not.toContain('PRIVATE')
        expect(element.querySelector('[role="status"]')).toBeNull()
    })
    it('uses a safe fallback for an unknown public failure', async () => {
        await outcome({ status: 'failed', format: 'csv', failure: new RequestError({ code: 'STORAGE_FAILED', message: 'PRIVATE source data', retryable: true }) })
        expect(element.querySelector('[role="alert"]')?.textContent).toBe('Could not read or prepare the learning file. Export the words again.')
        expect(element.textContent).not.toContain('PRIVATE')
    })
    it.each([false, true])('restores its initiating button only when focus was not moved (moved=%s)', async (moved) => {
        await render()
        button().focus()
        await act(async () => { button().click() })
        state.exporting = true
        state.exportKind = 'vocabulary'
        state.vocabularyExport = { status: 'running', format: 'csv', progress: { stage: 'capture' } }
        await render()
        if (moved) element.querySelector<HTMLButtonElement>('[data-outside]')!.focus()
        // jsdom keeps a disabled focused button active and makes blur a no-op;
        // enable it only for this simulated browser blur, then restore busy DOM.
        if (!moved) button().disabled = false
        const focused = document.activeElement as HTMLElement
        focused.blur()
        if (!moved) button().disabled = true
        expect(document.activeElement).toBe(document.body)
        await outcome({ status: 'empty', format: 'csv' })
        expect(document.activeElement).toBe(moved ? document.body : button())
    })
    it('discards focus ownership on idle/client invalidation and removes its listener after unmount', async () => {
        await render()
        button().focus()
        await act(async () => { button().click() })
        state.vocabularyExport = { status: 'running', format: 'csv', progress: { stage: 'capture' } }
        state.exporting = true
        await render()
        await outcome({ status: 'idle' })
        button().blur()
        await outcome({ status: 'empty', format: 'anki' })
        expect(document.activeElement).toBe(document.body)
        await act(async () => { root.render(null) })
        document.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
        await render()
        expect(document.activeElement).toBe(document.body)
    })
})
