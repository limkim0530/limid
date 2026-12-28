import { DEFAULT_SETTINGS, type Settings } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequestError } from '../../platform/chrome/runtime/request-error'
import { memoryBackupSnapshots } from '../../test-utils/backup'
import { DataSection } from './DataSection'
import { ResetSettingsControl, ResetSettingsSection } from './ResetSettingsSection'

let root: Root
let element: HTMLDivElement
let adopted: Settings[]
function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    adopted = []
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

const button = (label: string): HTMLButtonElement => {
    const found = Array.from(element.querySelectorAll('button')).find((candidate) => candidate.textContent === label)
    if (!found) throw new Error(`button ${label} missing`)
    return found
}
const labels = (): string[] => Array.from(element.querySelectorAll('button')).map((item) => item.textContent ?? '')
const alertText = (): string | undefined => element.querySelector('[role="alert"]')?.textContent ?? undefined
async function click(target: HTMLButtonElement): Promise<void> {
    await act(async () => { target.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

describe('ResetSettingsControl', () => {
    it('asks for confirmation, then resets and hands the defaults to the page', async () => {
        const calls: number[] = []
        await act(async () => {
            root.render(<ResetSettingsControl settings={{ reset: () => { calls.push(1); return Promise.resolve(structuredClone(DEFAULT_SETTINGS)) } }} onReset={(next) => adopted.push(next)} />)
        })
        expect(labels()).toEqual(['Reset all settings'])
        await click(button('Reset all settings'))
        expect(labels()).toEqual(['Reset now', 'Keep'])
        expect(calls).toEqual([])
        await click(button('Keep'))
        expect(labels()).toEqual(['Reset all settings'])
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        expect(calls).toEqual([1])
        expect(adopted).toEqual([DEFAULT_SETTINGS])
        expect(labels()).toEqual(['Reset all settings'])
        expect(alertText()).toBeUndefined()
    })

    it('words a failure by its public error and keeps the confirmation open', async () => {
        await act(async () => {
            root.render(<ResetSettingsControl settings={{ reset: () => Promise.reject(new RequestError({ code: 'STORAGE_FAILED', message: 'Storage refused the removal.', retryable: true })) }} onReset={(next) => adopted.push(next)} />)
        })
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        expect(alertText()).toBe('Storage refused the removal.')
        expect(labels()).toEqual(['Reset now', 'Keep'])
        expect(adopted).toEqual([])
        await click(button('Keep'))
        expect(alertText()).toBeUndefined()
    })

    it('falls back to the catalog sentence for a non-public failure', async () => {
        await act(async () => {
            root.render(<ResetSettingsControl settings={{ reset: () => Promise.reject(new Error('boom')) }} onReset={(next) => adopted.push(next)} />)
        })
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        expect(alertText()).toBe('Could not reset settings.')
    })

    it('reserves synchronously, blocks same-tick Keep and reset repeats, and releases after failure for a manual retry', async () => {
        const pending = deferred<Settings>()
        const reset = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(DEFAULT_SETTINGS)
        await act(async () => { root.render(<ResetSettingsControl settings={{ reset }} onReset={(next) => adopted.push(next)} />) })
        await click(button('Reset all settings'))
        await act(async () => { button('Reset now').click(); button('Reset now').click(); button('Keep').click() })
        expect(reset).toHaveBeenCalledTimes(1)
        expect(button('Keep').disabled).toBe(true)
        await act(async () => { pending.reject(new Error('reset failed')) })
        expect(labels()).toEqual(['Reset now', 'Keep'])
        expect(adopted).toEqual([])
        await click(button('Reset now'))
        expect(reset).toHaveBeenCalledTimes(2)
        expect(adopted).toEqual([DEFAULT_SETTINGS])
    })

    it('rejects a parent gate without issuing Reset and reads parent busy before the next render', async () => {
        const reset = vi.fn(async () => DEFAULT_SETTINGS)
        const beginReset = vi.fn(() => undefined)
        let blocked = true
        await act(async () => { root.render(<ResetSettingsControl settings={{ reset }} onReset={(next) => adopted.push(next)} isDisabled={() => blocked} beginReset={beginReset} />) })
        await click(button('Reset all settings'))
        expect(labels()).toEqual(['Reset all settings'])
        expect(beginReset).not.toHaveBeenCalled()
        blocked = false
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        expect(beginReset).toHaveBeenCalledTimes(1)
        expect(reset).not.toHaveBeenCalled()
        expect(alertText()).toBeUndefined()
        expect(button('Reset now').disabled).toBe(false)
    })

    it.each([true, false])('does not let an old source Reset %s callback or finally affect the new source operation', async (success) => {
        const old = deferred<Settings>(), fresh = deferred<Settings>()
        const oldSettings = { reset: vi.fn(() => old.promise) }, newSettings = { reset: vi.fn(() => fresh.promise) }
        const oldCallback = vi.fn(), newCallback = vi.fn()
        let oldActive = true, newActive = true
        const oldRelease = vi.fn(() => { oldActive = false }), newRelease = vi.fn(() => { newActive = false })
        await act(async () => { root.render(<ResetSettingsControl settings={oldSettings} onReset={oldCallback} beginReset={() => ({ current: () => oldActive, release: oldRelease })} />) })
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        await act(async () => { root.render(<ResetSettingsControl settings={newSettings} onReset={newCallback} beginReset={() => ({ current: () => newActive, release: newRelease })} />) })
        expect(oldActive).toBe(false)
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        await act(async () => { if (success) old.resolve(DEFAULT_SETTINGS); else old.reject(new Error('old reset failed')) })
        expect(oldCallback).not.toHaveBeenCalled()
        expect(newRelease).not.toHaveBeenCalled()
        expect(button('Reset now').disabled).toBe(true)
        expect(alertText()).toBeUndefined()
        await act(async () => { fresh.resolve(DEFAULT_SETTINGS) })
        expect(newCallback).toHaveBeenCalledExactlyOnceWith(DEFAULT_SETTINGS)
        expect(newActive).toBe(false)
        expect(labels()).toEqual(['Reset all settings'])
    })

    it('does not cancel a pending reset when the same source callback rerenders', async () => {
        const pending = deferred<Settings>()
        const settings = { reset: vi.fn(() => pending.promise) }
        const callback = vi.fn(), laterCallback = vi.fn(), release = vi.fn()
        await act(async () => { root.render(<ResetSettingsControl settings={settings} onReset={callback} beginReset={() => ({ current: () => true, release })} />) })
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        await act(async () => { root.render(<ResetSettingsControl settings={settings} onReset={laterCallback} beginReset={() => undefined} />) })
        expect(button('Reset now').disabled).toBe(true)
        expect(release).not.toHaveBeenCalled()
        await act(async () => { pending.resolve(DEFAULT_SETTINGS) })
        expect(callback).toHaveBeenCalledExactlyOnceWith(DEFAULT_SETTINGS)
        expect(laterCallback).not.toHaveBeenCalled()
        expect(release).toHaveBeenCalledTimes(1)
    })
})

describe('ResetSettingsSection', () => {
    it('leads to the backup first, confirms the reset and reports it until the next attempt', async () => {
        const openBackup = vi.fn()
        await act(async () => {
            root.render(<ResetSettingsSection settings={{ reset: () => Promise.resolve(structuredClone(DEFAULT_SETTINGS)) }} onReset={(next) => adopted.push(next)} onOpenBackup={openBackup} />)
        })
        expect([...element.querySelectorAll('.setting-row')].map((row) => row.querySelector('.setting-label > span')?.textContent)).toEqual(['Back up first', 'Reset all settings'])
        await click(button('Go to backup'))
        expect(openBackup).toHaveBeenCalledOnce()
        await click(button('Reset all settings'))
        expect(labels()).toEqual(['Go to backup', 'Reset now', 'Keep'])
        await click(button('Keep'))
        expect(adopted).toEqual([])
        await click(button('Reset all settings'))
        await click(button('Reset now'))
        expect(adopted).toEqual([DEFAULT_SETTINGS])
        expect(element.querySelector('[role="status"]')?.textContent).toBe('Settings were reset to their defaults.')
        await click(button('Reset all settings'))
        expect(element.querySelector('[role="status"]')).toBeNull()
    })
})

describe('DataSection', () => {
    it('renders the Data heading with the Backup and Import segments', async () => {
        const clients = {
            settings: { load: () => Promise.resolve(structuredClone(DEFAULT_SETTINGS)), save: (next: Settings) => Promise.resolve(next) },
            history: { list: () => Promise.resolve({ items: [], truncated: false }), count: () => Promise.resolve(0), subscribe: () => () => undefined },
            vocabulary: { list: () => Promise.resolve({ items: [], truncated: false }), count: () => Promise.resolve(0), subscribe: () => () => undefined },
            backup: { ...memoryBackupSnapshots({ history: [], vocabulary: [] }), importHistory: () => Promise.reject(new Error('unused')), importVocabulary: () => Promise.reject(new Error('unused')) },
        }
        await act(async () => {
            root.render(<DataSection backup={clients} dirty={false} onSettingsImported={(next) => adopted.push(next)} reminder={{ enabled: true, onChange: () => undefined }} />)
        })
        const section = element.querySelector('section[aria-labelledby="data-heading"]')
        expect(section?.querySelector('#data-heading')?.textContent).toBe('Backup & sync')
        expect(Array.from(section?.querySelectorAll('h4') ?? []).map((item) => item.textContent)).toEqual(['Backup export', 'Vocabulary learning export', 'Import backup'])
        expect(labels()).toEqual(['Export backup', 'Export words', 'Choose backup file'])
    })
})
