import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY, type Settings } from '@limid/contracts'
import { SETTINGS_FORMAT } from '@limid/contracts/stored-formats'
import { describe, expect, it, vi } from 'vitest'
import { fakeStorageArea, TEST_SETTINGS } from '../../../test-utils/fakes'
import { listStep, olderSettings, readSample, settingsStep } from '../../../test-utils/older-format'
import { createChromeSettingsRepository, ensureTrustedStorageAccess, SettingsConflictError } from './chrome-settings-repository'

const NON_CURRENT_SETTINGS = { ...TEST_SETTINGS, schemaVersion: 99 }
const { history: _history, ...missingHistory } = TEST_SETTINGS
const { included: _included, ...missingIncluded } = TEST_SETTINGS.sites
const invalidCurrentSettings = [
    ['stored null', null], ['missing group', missingHistory],
    ['missing nested field', { ...TEST_SETTINGS, sites: missingIncluded }],
    ['renamed built-in', { ...TEST_SETTINGS, actions: TEST_SETTINGS.actions.map(action => action.id === 'translate' ? { ...action, name: '翻译' } : action) }],
] as const

describe('createChromeSettingsRepository', () => {
    it('commits all three visual values once, normalizes RGB and preserves revision ownership', async () => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        const set = vi.spyOn(area, 'set')
        const repo = createChromeSettingsRepository(area)
        const next: Settings = { ...structuredClone(TEST_SETTINGS), appearance: { ...TEST_SETTINGS.appearance, fontSize: 'large', density: 'compact', accentColor: '#ABCDEF' } }
        await repo.save(next)
        const saved = await repo.load()
        expect(saved.appearance).toEqual({ ...next.appearance, accentColor: '#abcdef' })
        expect(saved.revision).toBe(TEST_SETTINGS.revision + 1)
        expect(set).toHaveBeenCalledTimes(1)
        expect(next.appearance.accentColor).toBe('#ABCDEF')
        await expect(repo.save(next)).rejects.toBeInstanceOf(SettingsConflictError)
        expect(set).toHaveBeenCalledTimes(1)
        expect(await repo.load()).toEqual(saved)
    })
    it.each([
        ['fontSize', 'Large'], ['density', 'dense'], ['accentColor', '#abc'], ['accentColor', '#abcdef\n'], ['accentColor', undefined],
    ])('rejects bad visual %s before storage and retains the saved object', async (field, value) => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        const get = vi.spyOn(area, 'get'), set = vi.spyOn(area, 'set')
        const repo = createChromeSettingsRepository(area)
        const bad: unknown = { ...structuredClone(TEST_SETTINGS), appearance: { ...TEST_SETTINGS.appearance, [field]: value } }
        await expect(repo.save(bad as Settings)).rejects.toThrow()
        expect(get).not.toHaveBeenCalled()
        expect(set).not.toHaveBeenCalled()
        expect(area.data.settings).toEqual(TEST_SETTINGS)
    })
    it('retains an incomplete current appearance until explicit remove-only Reset, preserving other stores', async () => {
        const settings: Record<string, unknown> = structuredClone(TEST_SETTINGS)
        const appearance = settings.appearance as Record<string, unknown>
        Reflect.deleteProperty(appearance, 'accentColor')
        const other = { quickCardPosition: { x: { edge: 'right', offset: 8 }, y: { edge: 'bottom', offset: 8 } }, capabilityCatalog: { synthetic: true } }
        const area = fakeStorageArea({ settings, ...other })
        const set = vi.spyOn(area, 'set'), remove = vi.spyOn(area, 'remove')
        const repo = createChromeSettingsRepository(area)
        await expect(repo.load()).rejects.toThrow()
        expect(area.data).toEqual({ settings, ...other })
        expect(set).not.toHaveBeenCalled()
        await repo.reset()
        expect(remove).toHaveBeenCalledExactlyOnceWith('settings')
        expect(area.data).toEqual(other)
        expect((await repo.load()).appearance).toEqual(DEFAULT_SETTINGS.appearance)
        expect(set).not.toHaveBeenCalled()
    })
    it('returns defaults when nothing is stored, without writing', async () => {
        const area = fakeStorageArea()
        const set = vi.spyOn(area, 'set')
        const remove = vi.spyOn(area, 'remove')
        const repo = createChromeSettingsRepository(area)
        expect(await repo.load()).toEqual(DEFAULT_SETTINGS)
        expect(area.data).toEqual({})
        expect(set).not.toHaveBeenCalled()
        expect(remove).not.toHaveBeenCalled()
    })

    it('round-trips valid settings', async () => {
        const area = fakeStorageArea()
        const repo = createChromeSettingsRepository(area)
        await repo.save(TEST_SETTINGS)
        expect(await repo.load()).toEqual({ ...TEST_SETTINGS, revision: 1 })
    })

    it('refuses to persist invalid settings', async () => {
        const area = fakeStorageArea()
        const repo = createChromeSettingsRepository(area)
        await expect(repo.save({ ...TEST_SETTINGS, revision: -1 })).rejects.toThrow()
        expect(area.data).toEqual({})
    })

    it('preserves corrupt data and refuses a destructive fallback save', async () => {
        const issues: string[] = []
        const area = fakeStorageArea({ [SETTINGS_STORAGE_KEY]: { schemaVersion: 2, providers: 'nope' } })
        const repo = createChromeSettingsRepository(area, { onInvalid: (i) => issues.push(i) })
        await expect(repo.load()).rejects.toMatchObject({ code: 'CONFIG_INVALID' })
        await expect(repo.save(TEST_SETTINGS)).rejects.toMatchObject({ code: 'CONFIG_INVALID' })
        expect(area.data.settings).toEqual({ schemaVersion: 2, providers: 'nope' })
        expect(issues).toEqual(['v2', 'v2'])
    })

    it('refuses a non-current version without writing or creating another key', async () => {
        const issues: string[] = []
        const area = fakeStorageArea({ [SETTINGS_STORAGE_KEY]: NON_CURRENT_SETTINGS })
        const repo = createChromeSettingsRepository(area, { onInvalid: (i) => issues.push(i) })
        await expect(repo.load()).rejects.toMatchObject({ code: 'CONFIG_INVALID' })
        await expect(repo.load()).rejects.toMatchObject({ code: 'CONFIG_INVALID' })
        expect(area.data).toEqual({ [SETTINGS_STORAGE_KEY]: NON_CURRENT_SETTINGS })
        expect(issues).toEqual(['v99', 'v99'])
    })

    it.each(invalidCurrentSettings)('retains %s, refuses a valid overwrite, and recovers only after remove', async (_name, raw) => {
        const area = fakeStorageArea({ settings: structuredClone(raw), quickCardPosition: { x: 2, y: 3 }, capabilityCatalog: { kept: true } })
        const before = structuredClone(area.data)
        const set = vi.spyOn(area, 'set')
        const remove = vi.spyOn(area, 'remove')
        const issues = vi.fn()
        const repo = createChromeSettingsRepository(area, { onInvalid: issues })
        await expect(repo.load()).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'settings-unreadable' })
        await expect(repo.save(TEST_SETTINGS)).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'settings-unreadable' })
        expect(set).not.toHaveBeenCalled()
        expect(remove).not.toHaveBeenCalled()
        expect(area.data).toEqual(before)
        expect(issues.mock.calls).toEqual(Array.from({ length: 2 }, () => [raw === null ? 'vNaN' : 'v3']))
        await repo.reset()
        expect(remove).toHaveBeenCalledExactlyOnceWith('settings')
        expect(area.data).toEqual({ quickCardPosition: before.quickCardPosition, capabilityCatalog: before.capabilityCatalog })
        expect(await repo.load()).toEqual(DEFAULT_SETTINGS)
        await repo.save(TEST_SETTINGS)
        expect(await repo.load()).toEqual({ ...TEST_SETTINGS, revision: 1 })
    })

    it.each(invalidCurrentSettings)('rejects an incoming %s before reading or writing', async (_name, raw) => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        const get = vi.spyOn(area, 'get')
        const set = vi.spyOn(area, 'set')
        const repo = createChromeSettingsRepository(area)
        await expect(repo.save(raw as Settings)).rejects.toThrow()
        expect(get).not.toHaveBeenCalled()
        expect(set).not.toHaveBeenCalled()
        expect(area.data.settings).toEqual(TEST_SETTINGS)
    })

    it.each(['get', 'set', 'remove'] as const)('continues queued work after a rejected %s', async (method) => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        vi.spyOn(area, method).mockRejectedValueOnce(new Error('synthetic storage fault'))
        const repo = createChromeSettingsRepository(area)
        const failing = method === 'get' ? repo.load() : method === 'set' ? repo.save(TEST_SETTINGS) : repo.reset()
        const next = repo.load()
        await expect(failing).rejects.toThrow('synthetic storage fault')
        expect(await next).toEqual(TEST_SETTINGS)
        await repo.save(TEST_SETTINGS)
        expect((await repo.load()).revision).toBe(1)
        await repo.reset()
        expect(await repo.load()).toEqual(DEFAULT_SETTINGS)
    })

    it.each(invalidCurrentSettings)('does not publish %s and reports its previous value as unknown', async (_name, raw) => {
        const area = fakeStorageArea()
        const issues = vi.fn()
        const repo = createChromeSettingsRepository(area, { onInvalid: issues })
        const seen = vi.fn()
        repo.subscribe(seen)
        await area.set({ settings: structuredClone(raw) })
        expect(seen).not.toHaveBeenCalled()
        await area.set({ settings: structuredClone(TEST_SETTINGS) })
        expect(seen).toHaveBeenCalledExactlyOnceWith(TEST_SETTINGS, undefined)
        await area.set({ settings: structuredClone(raw) })
        expect(seen).toHaveBeenCalledTimes(1)
        await repo.reset()
        expect(seen).toHaveBeenLastCalledWith(DEFAULT_SETTINGS, undefined)
        expect(seen).toHaveBeenCalledTimes(2)
        expect(issues).toHaveBeenCalledTimes(2)
    })

    it('notifies subscribers on change and supports unsubscribe', async () => {
        const area = fakeStorageArea()
        const repo = createChromeSettingsRepository(area)
        const seen: string[] = []
        const stop = repo.subscribe((s) => seen.push(s.translation.targetLanguage))
        await repo.save({ ...TEST_SETTINGS, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'ja' } })
        stop()
        await repo.save({ ...await repo.load(), translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'ko' } })
        expect(seen).toEqual(['ja'])
    })

    it('hands subscribers the previous value: the defaults before the first write, unknown when it was unreadable', async () => {
        const area = fakeStorageArea()
        const repo = createChromeSettingsRepository(area)
        const seen: string[] = []
        repo.subscribe((next, previous) => seen.push(`${previous?.translation.targetLanguage ?? 'none'}->${next.translation.targetLanguage}`))
        await repo.save({ ...TEST_SETTINGS, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'ja' } })
        await repo.save({ ...await repo.load(), translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'ko' } })
        await area.set({ [SETTINGS_STORAGE_KEY]: { schemaVersion: 2, providers: 'nope' } })
        await area.set({ [SETTINGS_STORAGE_KEY]: { ...TEST_SETTINGS, revision: 5 } })
        expect(seen).toEqual(['auto->ja', 'ja->ko', 'none->zh-Hans'])
    })

    it('serializes simultaneous commits and rejects a stale revision', async () => {
        const area = fakeStorageArea()
        const repo = createChromeSettingsRepository(area)
        const first = TEST_SETTINGS
        const second = { ...first, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'fr' } }
        const results = await Promise.allSettled([repo.save(first), repo.save(second)])
        expect(results[0]?.status).toBe('fulfilled')
        const rejected = results[1]
        if (rejected?.status !== 'rejected') throw new Error('Expected a revision conflict')
        expect(rejected.reason).toBeInstanceOf(SettingsConflictError)
        expect((await repo.load()).translation.targetLanguage).toBe('zh-Hans')
        await repo.save({ ...second, revision: 1 })
        expect((await repo.load()).translation.targetLanguage).toBe('fr')
    })

    it('restricts storage to trusted contexts and propagates access restriction failures', async () => {
        const calls: unknown[] = []
        await ensureTrustedStorageAccess({ setAccessLevel: (o) => (calls.push(o), Promise.resolve()) })
        expect(calls).toEqual([{ accessLevel: 'TRUSTED_CONTEXTS' }])
        const failure = new Error('Access restriction failed')
        await expect(ensureTrustedStorageAccess({ setAccessLevel: () => Promise.reject(failure) })).rejects.toBe(failure)
    })
})

describe('reset', () => {
    it('removes the stored key so the next load yields the defaults, without writing a default object', async () => {
        const area = fakeStorageArea({ [SETTINGS_STORAGE_KEY]: { ...TEST_SETTINGS, revision: 7 } })
        const repo = createChromeSettingsRepository(area)
        await repo.reset()
        expect(area.data).toEqual({})
        expect(await repo.load()).toEqual(DEFAULT_SETTINGS)
        expect(area.data).toEqual({})
    })

    it('clears unreadable data that load and save both refuse', async () => {
        const issues: string[] = []
        const area = fakeStorageArea({ [SETTINGS_STORAGE_KEY]: NON_CURRENT_SETTINGS })
        const repo = createChromeSettingsRepository(area, { onInvalid: (i) => issues.push(i) })
        await expect(repo.load()).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'settings-unreadable' })
        await repo.reset()
        expect(area.data).toEqual({})
        expect(await repo.load()).toEqual(DEFAULT_SETTINGS)
        expect(issues.length).toBe(1)
    })

    it('hands subscribers the defaults with an unknown previous value when corrupt data is removed', async () => {
        const area = fakeStorageArea({ [SETTINGS_STORAGE_KEY]: { schemaVersion: 2, providers: 'nope' } })
        const repo = createChromeSettingsRepository(area)
        const seen: { next: string; previous: string | undefined }[] = []
        repo.subscribe((next, previous) => seen.push({ next: next.translation.targetLanguage, previous: previous?.translation.targetLanguage }))
        await repo.reset()
        expect(seen).toEqual([{ next: DEFAULT_SETTINGS.translation.targetLanguage, previous: undefined }])
        await area.set({ [SETTINGS_STORAGE_KEY]: TEST_SETTINGS })
        await repo.reset()
        expect(seen[1]).toEqual({ next: 'zh-Hans', previous: DEFAULT_SETTINGS.translation.targetLanguage })
        expect(seen[2]).toEqual({ next: DEFAULT_SETTINGS.translation.targetLanguage, previous: 'zh-Hans' })
    })

    it('shares the queue with load and save', async () => {
        const area = fakeStorageArea()
        const repo = createChromeSettingsRepository(area)
        const results = await Promise.allSettled([repo.save(TEST_SETTINGS), repo.reset(), repo.load()])
        expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled'])
        expect(area.data).toEqual({})
    })
})

describe('settings of an older version', () => {
    const stored = { ...TEST_SETTINGS, revision: 7 }

    it('reads those of the first published version', async () => {
        for (const settings of readSample('settings-3')) {
            expect(await createChromeSettingsRepository(fakeStorageArea({ settings })).load()).toEqual(settings)
        }
    })

    it('are upgraded on every read and written only with the next change', async () => {
        listStep(SETTINGS_FORMAT.steps, 2, settingsStep)
        const older = olderSettings(stored), area = fakeStorageArea({ settings: older }), set = vi.spyOn(area, 'set')
        const repo = createChromeSettingsRepository(area)
        expect([await repo.load(), await repo.load()]).toEqual([stored, stored])
        expect(set).not.toHaveBeenCalled()
        expect(area.data.settings).toEqual(older)
        const seen = vi.fn()
        repo.subscribe(seen)
        await repo.save({ ...stored, history: { ...stored.history, enabled: false } })
        const saved = { ...stored, revision: 8, history: { ...stored.history, enabled: false } }
        expect(area.data.settings).toEqual(saved)
        expect(seen).toHaveBeenCalledExactlyOnceWith(saved, stored)
    })

    it('stay as they are when the upgrade fails, and are read once it works', async () => {
        listStep(SETTINGS_FORMAT.steps, 2, () => { throw new Error('broken step') })
        const older = olderSettings(stored), area = fakeStorageArea({ settings: older }), issues = vi.fn()
        const repo = createChromeSettingsRepository(area, { onInvalid: issues })
        await expect(repo.load()).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'settings-unreadable' })
        await expect(repo.save(stored)).rejects.toMatchObject({ reason: 'settings-unreadable' })
        expect(issues.mock.calls).toEqual([['v2'], ['v2']])
        expect(area.data.settings).toEqual(older)
        listStep(SETTINGS_FORMAT.steps, 2, settingsStep)
        expect(await repo.load()).toEqual(stored)
    })
})
