import { contentSender } from '../test-utils/frames'
import { DEFAULT_SETTINGS } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createChromeCatalogRepository } from '../platform/chrome/storage/chrome-catalog-repository'
import { createChromeSettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { fakeStorageArea, packagedCatalogs as catalogs, TEST_CATALOG, TEST_PACKAGED_CATALOG, TEST_SETTINGS } from '../test-utils/fakes'
import { createManagementHandler, isExtensionPage, isRegionCapturePage } from './management-handler'
import { createModelCatalogs } from './model-catalogs'

const sender = { id: 'extension', url: 'chrome-extension://extension/options.html' }
const { history: _history, ...missingHistory } = TEST_SETTINGS
const { language: _language, ...missingLanguage } = TEST_SETTINGS.appearance
const invalidSettings = [['null', null], ['missing group', missingHistory], ['missing nested field', { ...TEST_SETTINGS, appearance: missingLanguage }], ['renamed built-in', { ...TEST_SETTINGS, actions: TEST_SETTINGS.actions.map(action => action.id === 'polish' ? { ...action, name: 'Renamed polish' } : action) }]] as const

describe('trusted settings management', () => {
    it.each(invalidSettings)('rejects %s save input before calling the repository', async (_name, payload) => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        const repo = createChromeSettingsRepository(area)
        const load = vi.spyOn(repo, 'load')
        const save = vi.spyOn(repo, 'save')
        const set = vi.spyOn(area, 'set')
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const response = await handler({ version: 1, type: 'management.settings.save', payload }, sender)
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: _name === 'renamed built-in' ? 'builtin-name-fixed' : 'settings-invalid', retryable: false } } })
        expect(JSON.stringify(response)).not.toContain('sk-test-secret')
        expect(load).not.toHaveBeenCalled()
        expect(save).not.toHaveBeenCalled()
        expect(set).not.toHaveBeenCalled()
        expect(area.data.settings).toEqual(TEST_SETTINGS)
    })

    it.each(invalidSettings)('maps stored %s to retained data and recovers through explicit reset', async (_name, raw) => {
        const area = fakeStorageArea({ settings: structuredClone(raw) })
        const handler = createManagementHandler(createChromeSettingsRepository(area), 'extension', catalogs)
        const before = structuredClone(area.data)
        for (const request of [{ version: 1, type: 'management.settings.get' }, { version: 1, type: 'management.settings.save', payload: TEST_SETTINGS }]) {
            expect(await handler(request, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'settings-unreadable' } } })
            expect(area.data).toEqual(before)
        }
        expect(await handler({ version: 1, type: 'management.settings.reset' }, sender)).toEqual({ version: 1, type: 'management.settings', payload: DEFAULT_SETTINGS })
        expect(area.data).toEqual({})
        expect(await handler({ version: 1, type: 'management.settings.save', payload: TEST_SETTINGS }, sender)).toMatchObject({ type: 'management.settings', payload: { revision: 1, selection: { inputControls: true, autoOpen: false }, appearance: { theme: 'system', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null } } })
    })

    it('checks both extension identity and exact page origin/path', () => {
        expect(isExtensionPage(sender, 'extension', 'options.html')).toBe(true)
        for (const candidate of [
            { ...sender, id: 'other' }, { ...sender, url: 'https://extension/options.html' },
            { ...sender, url: 'chrome-extension://extension.evil/options.html' },
            { ...sender, url: 'chrome-extension://extension/sidepanel.html' },
        ]) expect(isExtensionPage(candidate, 'extension', 'options.html')).toBe(false)
    })

    it('recognizes the area overlay only inside a real tab', () => {
        const overlay = { id: 'extension', url: 'chrome-extension://extension/region-capture.html#s1', tab: { id: 4, windowId: 2 } }
        expect(isRegionCapturePage(overlay, 'extension')).toBe(true)
        for (const candidate of [
            { ...overlay, tab: undefined }, { ...overlay, tab: { id: -1, windowId: 2 } }, { ...overlay, tab: { id: 4 } },
            { ...overlay, id: 'other' }, { ...overlay, url: 'chrome-extension://extension/sidepanel.html' }, { ...overlay, url: 'https://example.com/region-capture.html' },
        ]) expect(isRegionCapturePage(candidate, 'extension')).toBe(false)
    })

    it('does not expose keys or accept writes from a content script', async () => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        const handler = createManagementHandler(createChromeSettingsRepository(area), 'extension', catalogs)
        const content = contentSender('https://example.com', { id: 'extension', tab: { id: 1, windowId: 1 } })
        expect(handler({ version: 1, type: 'management.settings.get' }, content)).toBeUndefined()
        expect(handler({ version: 1, type: 'management.settings.save', payload: structuredClone(TEST_SETTINGS) }, content)).toBeUndefined()
        expect((await createChromeSettingsRepository(area).load()).revision).toBe(0)
    })

    it('reports a conflict without overwriting the winning changes', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const original = await repo.load()
        const save = (name: string) => handler({ version: 1, type: 'management.settings.save', payload: {
            ...original, providers: original.providers.map((provider) => ({ ...provider, name })),
        } }, sender)
        const first = await save('First edit')
        expect(first).toMatchObject({ type: 'management.settings', payload: { revision: 1 } })
        expect(await save('Stale edit')).toEqual({ version: 1, type: 'management.conflict' })
        expect((await repo.load()).providers[0]?.name).toBe('First edit')
    })

    it('rejects a bad provider URL before saving any configuration', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const payload = await repo.load()
        payload.providers[0]!.baseUrl = 'javascript:alert(1)'
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID' } } })
        expect((await repo.load()).revision).toBe(0)
    })

    it('reconciles unknown-model parameters and rejects known-model ranges', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const payload = await repo.load()
        payload.providers[0]!.models[0]!.generationPreferences.temperature = 500
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'error' })
        payload.providers[0]!.models[0]!.id = 'private-unknown'
        payload.providers[0]!.defaultModelId = 'private-unknown'
        payload.providers[0]!.models[0]!.generationPreferences.temperature = 1
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'management.settings' })
        expect((await repo.load()).providers[0]!.models[0]!.generationPreferences).toEqual({ reasoning: { mode: 'provider-default' } })
    })
})

describe('protocol-aware validation', () => {
    it('validates action overrides against the protocol of the provider they target', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const payload = await repo.load()
        payload.providers.push({
            id: 'claude', name: 'Claude', protocol: 'anthropic-messages', dialect: 'standard', baseUrl: 'https://api.anthropic.com', apiKey: 'k',
            defaultModelId: 'claude-opus-5', models: [{ id: 'claude-opus-5', generationPreferences: { reasoning: { mode: 'effort', value: 'xhigh' } } }],
        })
        // xhigh exists for Claude Opus 5 but not for any openai-chat profile: a protocol mix-up would reset it.
        payload.actions[0]!.overrides = [{ providerId: 'claude', modelId: 'claude-opus-5', generationPreferences: { reasoning: { mode: 'effort', value: 'xhigh' }, temperature: 0.5 } }]
        const saved = await handler({ version: 1, type: 'management.settings.save', payload }, sender)
        expect(saved).toMatchObject({ type: 'management.settings' })
        const stored = await repo.load()
        expect(stored.providers[1]?.models[0]?.generationPreferences).toEqual({ reasoning: { mode: 'effort', value: 'xhigh' } })
        // Temperature is unsupported on Opus 5: dropped (UNSUPPORTED_OPTION), not rejected.
        expect(stored.actions[0]?.overrides[0]?.generationPreferences).toEqual({ reasoning: { mode: 'effort', value: 'xhigh' } })
    })

    it('rejects an endpoint type the protocol does not offer', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const payload = await repo.load()
        payload.providers[0]!.protocol = 'gemini-generate-content'
        payload.providers[0]!.dialect = 'azure'
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID' } } })
        expect((await repo.load()).revision).toBe(0)
    })
})

describe('per-model capability profiles', () => {
    const customProfile = { reasoning: { kind: 'effort' as const, values: ['low', 'high'], defaultValue: 'low', canDisable: false }, temperature: { supported: false as const }, parameterStyle: 'openai.reasoning-effort' as const }

    it('validates preferences against the model’s own profile and stores it', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const payload = await repo.load()
        const model = payload.providers[0]!.models[0]!
        model.id = 'private-unknown'
        payload.providers[0]!.defaultModelId = 'private-unknown'
        model.generationPreferences = { reasoning: { mode: 'effort', value: 'high' } }
        // Without a profile the unknown model resets the effort selection.
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'management.settings' })
        expect((await repo.load()).providers[0]!.models[0]!.generationPreferences).toEqual({ reasoning: { mode: 'provider-default' } })

        const withProfile = await repo.load()
        withProfile.providers[0]!.models[0]!.capabilities = customProfile
        withProfile.providers[0]!.models[0]!.generationPreferences = { reasoning: { mode: 'effort', value: 'high' } }
        withProfile.actions[0]!.overrides = [{ providerId: 'p1', modelId: 'private-unknown', generationPreferences: { reasoning: { mode: 'effort', value: 'low' }, temperature: 0.3 } }]
        expect(await handler({ version: 1, type: 'management.settings.save', payload: withProfile }, sender)).toMatchObject({ type: 'management.settings' })
        const stored = await repo.load()
        expect(stored.providers[0]!.models[0]!.capabilities).toEqual(customProfile)
        expect(stored.providers[0]!.models[0]!.generationPreferences).toEqual({ reasoning: { mode: 'effort', value: 'high' } })
        // Action overrides resolve through the same profile: effort kept, unsupported temperature dropped.
        expect(stored.actions[0]!.overrides[0]!.generationPreferences).toEqual({ reasoning: { mode: 'effort', value: 'low' } })
    })

    it('rejects a profile whose parameter style belongs to another protocol with a stable sub-code', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const payload = await repo.load()
        payload.providers[0]!.models[0]!.capabilities = { ...customProfile, parameterStyle: 'anthropic.adaptive-effort' }
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'capability-style-protocol' } } })
        payload.providers[0]!.models[0]!.capabilities = { ...customProfile, reasoning: { kind: 'budget', minTokens: 9, maxTokens: 1, canDisable: true }, parameterStyle: 'qwen.enable-thinking' }
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'capability-range-inverted' } } })
        expect((await repo.load()).revision).toBe(0)
    })

    it('saves a provider without a key, official endpoint included: a restored backup may lack keys', async () => {
        const repo = createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) }))
        const handler = createManagementHandler(repo, 'extension', catalogs)
        const payload = await repo.load()
        Object.assign(payload.providers[0]!, { protocol: 'anthropic-messages', dialect: 'custom-bearer', baseUrl: 'http://localhost:8080', apiKey: '' })
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'management.settings' })
        const next = await repo.load()
        next.providers[0]!.dialect = 'standard'
        expect(await handler({ version: 1, type: 'management.settings.save', payload: next }, sender)).toMatchObject({ type: 'management.settings', payload: { providers: [{ dialect: 'standard', apiKey: '' }] } })
        const gemini = await repo.load()
        Object.assign(gemini.providers[0]!, { protocol: 'gemini-generate-content', dialect: 'custom-bearer' })
        expect(await handler({ version: 1, type: 'management.settings.save', payload: gemini }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'dialect-not-allowed' } } })
    })
})

describe('settings reset', () => {
    it('removes the stored key and answers with the defaults, only for the Options page', async () => {
        const area = fakeStorageArea({ settings: { schemaVersion: 1 } })
        const events: string[] = []
        const handler = createManagementHandler(createChromeSettingsRepository(area), 'extension', catalogs, { onReset: (event) => events.push(event) })
        expect(handler({ version: 1, type: 'management.settings.reset' }, { id: 'extension', url: 'chrome-extension://extension/sidepanel.html' })).toBeUndefined()
        expect(handler({ version: 1, type: 'management.settings.reset' }, { id: 'extension', url: 'https://example.com', tab: { windowId: 1 } })).toBeUndefined()
        expect(area.data).toEqual({ settings: { schemaVersion: 1 } })
        expect(await handler({ version: 1, type: 'management.settings.reset' }, sender)).toEqual({ version: 1, type: 'management.settings', payload: DEFAULT_SETTINGS })
        expect(area.data).toEqual({})
        expect(events).toEqual(['settings.reset'])
    })

    it('reports a failed removal as a public error and keeps the stored data', async () => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        area.remove = () => Promise.reject(new Error('quota'))
        const events: string[] = []
        const handler = createManagementHandler(createChromeSettingsRepository(area), 'extension', catalogs, { onReset: (event) => events.push(event) })
        expect(await handler({ version: 1, type: 'management.settings.reset' }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'UNKNOWN' } } })
        expect(area.data.settings).toMatchObject({ revision: 0 })
        expect(events).toEqual(['settings.reset-failed'])
    })
})

describe('remote capability catalog', () => {
    it('answers get / save / clear for the Options page only and never writes an empty or malformed catalog', async () => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        const catalog = createChromeCatalogRepository(area)
        const events: string[] = []
        const handler = createManagementHandler(createChromeSettingsRepository(area), 'extension', catalogs, { catalog, onCatalog: (event, detail) => events.push(detail ? `${event}:${detail}` : event) })
        const panel = { id: 'extension', url: 'chrome-extension://extension/sidepanel.html' }
        expect(handler({ version: 1, type: 'management.catalog.get' }, panel)).toBeUndefined()
        expect(handler({ version: 1, type: 'management.catalog.save', payload: TEST_CATALOG }, { id: 'extension', url: 'https://example.com', tab: { windowId: 1 } })).toBeUndefined()

        expect(await handler({ version: 1, type: 'management.catalog.get' }, sender)).toEqual({ version: 1, type: 'management.catalog' })
        expect(await handler({ version: 1, type: 'management.catalog.save', payload: TEST_CATALOG }, sender)).toEqual({ version: 1, type: 'management.catalog', payload: TEST_CATALOG })
        expect(area.data.capabilityCatalog).toEqual(TEST_CATALOG)

        const malformed = { ...TEST_CATALOG, catalog: { ...TEST_CATALOG.catalog, entries: [{ ...TEST_CATALOG.catalog.entries[0], parameterStyle: 'vendor.magic' }] } }
        expect(await handler({ version: 1, type: 'management.catalog.save', payload: malformed }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'catalog-invalid' } } })
        const empty = { ...TEST_CATALOG, catalog: { ...TEST_CATALOG.catalog, entries: [] } }
        expect(await handler({ version: 1, type: 'management.catalog.save', payload: empty }, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'catalog-invalid' } } })
        expect(area.data.capabilityCatalog).toEqual(TEST_CATALOG)

        expect(await handler({ version: 1, type: 'management.catalog.clear' }, sender)).toEqual({ version: 1, type: 'management.catalog' })
        expect(area.data).toEqual({ settings: structuredClone(TEST_SETTINGS) })
        expect(events).toEqual(['catalog.saved:2', 'catalog.cleared'])
    })

    it('validates saved preferences with the refreshed catalog, and a settings reset leaves it in place', async () => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS), capabilityCatalog: TEST_CATALOG })
        const repo = createChromeSettingsRepository(area)
        const catalog = createChromeCatalogRepository(area)
        const handler = createManagementHandler(repo, 'extension', createModelCatalogs(() => catalog.load(), () => Promise.resolve(TEST_PACKAGED_CATALOG), vi.fn()), { catalog })
        const payload = await repo.load()
        payload.providers[0]!.models[0]!.id = 'glm-5.3'
        payload.providers[0]!.defaultModelId = 'glm-5.3'
        payload.providers[0]!.models[0]!.generationPreferences = { reasoning: { mode: 'effort', value: 'max' }, temperature: 0.4 }
        payload.actions[0]!.overrides = [{ providerId: 'p1', modelId: 'glm-5.3', generationPreferences: { reasoning: { mode: 'effort', value: 'low' } } }]
        expect(await handler({ version: 1, type: 'management.settings.save', payload }, sender)).toMatchObject({ type: 'management.settings' })
        const stored = await repo.load()
        expect(stored.providers[0]!.models[0]!.generationPreferences).toEqual({ reasoning: { mode: 'effort', value: 'max' }, temperature: 0.4 })
        expect(stored.actions[0]!.overrides[0]!.generationPreferences).toEqual({ reasoning: { mode: 'effort', value: 'low' } })

        // Without the catalog the same model is unknown: the effort selection is reset, not rejected.
        const withoutCatalog = createManagementHandler(createChromeSettingsRepository(fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })), 'extension', catalogs)
        const bare = structuredClone(payload)
        expect(await withoutCatalog({ version: 1, type: 'management.settings.save', payload: bare }, sender)).toMatchObject({ type: 'management.settings', payload: { providers: [{ models: [{ generationPreferences: { reasoning: { mode: 'provider-default' } } }] }] } })

        expect(await handler({ version: 1, type: 'management.settings.reset' }, sender)).toMatchObject({ type: 'management.settings', payload: DEFAULT_SETTINGS })
        expect(area.data).toEqual({ capabilityCatalog: TEST_CATALOG })
    })

    it('a corrupt stored catalog reads as "not stored" and does not block saving settings', async () => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS), capabilityCatalog: { junk: true } })
        const repo = createChromeSettingsRepository(area)
        const catalog = createChromeCatalogRepository(area)
        const handler = createManagementHandler(repo, 'extension', createModelCatalogs(() => catalog.load(), () => Promise.resolve(TEST_PACKAGED_CATALOG), vi.fn()), { catalog })
        expect(await handler({ version: 1, type: 'management.catalog.get' }, sender)).toEqual({ version: 1, type: 'management.catalog' })
        expect(await handler({ version: 1, type: 'management.settings.save', payload: await repo.load() }, sender)).toMatchObject({ type: 'management.settings' })
    })

    it('refuses to save while the packaged catalog cannot be read, so no model loses its parameters, and saves once it can', async () => {
        const area = fakeStorageArea({ settings: structuredClone(TEST_SETTINGS) })
        const repo = createChromeSettingsRepository(area)
        const packaged = vi.fn<() => Promise<typeof TEST_PACKAGED_CATALOG>>(() => Promise.resolve(TEST_PACKAGED_CATALOG)).mockRejectedValueOnce(new Error('unreadable'))
        const unreadable = vi.fn()
        const handler = createManagementHandler(repo, 'extension', createModelCatalogs(() => Promise.resolve(undefined), packaged, unreadable))
        const payload = await repo.load()
        payload.providers[0]!.models[0] = { id: 'o4-mini', generationPreferences: { reasoning: { mode: 'effort', value: 'low' } } }
        payload.providers[0]!.defaultModelId = 'o4-mini'
        const request = { version: 1, type: 'management.settings.save', payload }
        expect(await handler(request, sender)).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'packaged-catalog', retryable: true } } })
        expect(unreadable).toHaveBeenCalledOnce()
        expect(area.data.settings).toEqual(TEST_SETTINGS)
        expect(await handler(request, sender)).toMatchObject({ type: 'management.settings', payload: { revision: 1, providers: [{ models: [{ generationPreferences: { reasoning: { mode: 'effort', value: 'low' } } }] }] } })
    })
})
