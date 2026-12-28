import { choosePageControl } from '../../test-utils/page-controls'
import { DEFAULT_SETTINGS, settingsSchema, type Settings } from '@limid/contracts'
import type { ProviderModelsDraft, ProviderModelsResult } from '@limid/contracts/provider-models'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/options/App'
import { nativeOptionsControl } from '../../test-utils/options-navigation'
import { RequestError } from '../../platform/chrome/runtime/request-error'
import { backupHistory, backupVocabulary, memoryBackupSnapshots } from '../../test-utils/backup'
import { TEST_PACKAGED_CATALOG } from '../../test-utils/fakes'
import { modelsDeferred } from '../../test-utils/provider-models-port'

function initial(): Settings {
    return settingsSchema.parse({ ...structuredClone(DEFAULT_SETTINGS), defaultProviderId: 'first', appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null },
        providers: [
            { id: 'first', name: 'First', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'http://127.0.0.1:4000/v1', apiKey: 'synthetic-first', defaultModelId: 'existing', models: [{ id: 'existing', generationPreferences: { reasoning: { mode: 'provider-default' }, temperature: 0.4 }, capabilities: { parameterStyle: 'none', reasoning: { kind: 'unsupported' }, temperature: { supported: true, min: 0, max: 2 } } }] },
            { id: 'second', name: 'Second', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'http://127.0.0.1:5000/v1', apiKey: 'synthetic-second', defaultModelId: 'second-model', models: [{ id: 'second-model', generationPreferences: { reasoning: { mode: 'provider-default' } } }] },
        ],
    })
}
let root: Root, element: HTMLDivElement, props: AppProps, stored: Settings, mounted: boolean
let requests: { connection: ProviderModelsDraft; signal: AbortSignal; reply: ReturnType<typeof modelsDeferred<ProviderModelsResult>> }[]
let listeners: Set<() => void>
let discoverMock: Mock<AppProps['modelsClient']['discover']>
let saveMock: Mock<AppProps['settings']['save']>
let testMock: Mock<AppProps['connectionTest']['test']>
let source: { history: ReturnType<typeof backupHistory>[]; vocabulary: ReturnType<typeof backupVocabulary>[] }

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    stored = initial(); requests = []; listeners = new Set(); mounted = true
    source = { history: [backupHistory(0)], vocabulary: [backupVocabulary(0)] }
    saveMock = vi.fn(async (next: Settings) => { stored = structuredClone({ ...next, revision: stored.revision + 1 }); return structuredClone(stored) })
    discoverMock = vi.fn((connection: ProviderModelsDraft, { signal }: { signal: AbortSignal }) => { const reply = modelsDeferred<ProviderModelsResult>(); requests.push({ connection: { ...connection }, signal, reply }); return reply.promise })
    testMock = vi.fn(() => ({ requestId: 'probe', cancel: vi.fn() }))
    props = {
        settings: { load: vi.fn(async () => structuredClone(stored)), save: saveMock, reset: vi.fn(async () => { stored = structuredClone(DEFAULT_SETTINGS); return structuredClone(stored) }), subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } } },
        modelsClient: { discover: discoverMock },
        catalog: { load: async () => undefined, save: async () => undefined, clear: async () => undefined },
        packagedCatalog: TEST_PACKAGED_CATALOG,
        connectionTest: { test: testMock, dispose: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: async () => ({ count: 1, favoriteCount: 0 }), count: async () => 1, setFavorite: vi.fn(), remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        vocabulary: { lookup: async () => undefined, collect: vi.fn(), sample: async () => [], generationWords: async () => [], review: async () => undefined, forget: vi.fn(), list: async () => ({ items: [], truncated: false }), count: async () => 1, clear: vi.fn(), subscribe: () => () => undefined },
        backup: { ...memoryBackupSnapshots(source), importHistory: vi.fn(async () => ({ added: 0, updated: 0, skipped: 0, overflow: 0, pruned: 0 })), importVocabulary: vi.fn(async () => ({ added: 0, updated: 0, skipped: 0, overflow: 0 })) },
        backupOptions: { now: () => new Date(0), appVersion: '0.1.0', download: vi.fn() },
        speech: { available: false, voices: async () => [], cancel: vi.fn(), speak: vi.fn() }, createId: () => 'created-provider', uiLanguage: 'en',
    }
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { if (mounted) await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks() })
const render = async (strict = false) => { await act(async () => root.render(strict ? <StrictMode><App {...props} /></StrictMode> : <App {...props} />)) }
function button(text: string): HTMLButtonElement {
    const node = [...element.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === text)
    if (!node) throw new Error('Missing button: ' + text)
    return node
}
const click = async (text: string) => { await act(async () => button(text).click()) }
function field(label: string): HTMLInputElement {
    const node = nativeOptionsControl(element, label) as HTMLInputElement | undefined
    if (!node) throw new Error('Missing field: ' + label)
    return node
}
function changeInput(label: string, value: string): void {
    const node = field(label)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
}
const input = async (label: string, value: string) => { await act(async () => changeInput(label, value)) }
function changeSelect(label: string, value: string): void {
    const node = element.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
    choosePageControl(node, value)
}
const checkbox = (id: string): HTMLInputElement => {
    const node = [...element.querySelectorAll('.model-discovery-item')].find(node => node.querySelector('.model-discovery-id')?.textContent === id)?.querySelector<HTMLInputElement>('input')
    if (!node) throw new Error('Missing model: ' + id)
    return node
}
const select = async (id: string) => { await act(async () => checkbox(id).click()) }
const complete = async (ids = ['existing', 'new-a', 'new-b'], index = requests.length - 1, truncated = false) => { await act(async () => requests[index]!.reply.resolve({ modelIds: ids, truncated })) }
const discover = async () => { await click('Discover models') }
const list = () => element.querySelector('.model-discovery-list')
const configuredIds = () => [...element.querySelectorAll('.model-list .model-select')].map(node => node.textContent)

describe('actual Options App model discovery and newest draft', () => {
    it('discovers without Save, starts with no selection, appends clean models and saves through the existing contract', async () => {
        await render(); const before = structuredClone({ stored, source })
        expect(discoverMock).not.toHaveBeenCalled()
        await click('Discover models')
        // No authorization step: the request leaves on the click.
        expect(discoverMock).toHaveBeenCalledTimes(1); expect(button('Discover models').disabled).toBe(true)
        expect(requests[0]!.connection).toEqual({ protocol: 'openai-chat', dialect: 'custom', baseUrl: 'http://127.0.0.1:4000/v1', apiKey: 'synthetic-first' })
        await complete(); expect(checkbox('existing').disabled).toBe(true)
        expect([...list()!.querySelectorAll<HTMLInputElement>('input')].every(node => !node.checked)).toBe(true)
        expect(button('Add selected models (0)').disabled).toBe(true); expect(button('Save changes').disabled).toBe(true)
        await select('new-b'); await select('new-a')
        const add = button('Add selected models (2)'); add.focus()
        await act(async () => { changeInput('Provider name', 'Latest name'); add.click() })
        expect(field('Model ID').value).toBe('new-a'); expect(document.activeElement).toBe(field('Model ID'))
        expect(field('Provider name').value).toBe('Latest name'); expect(configuredIds()).toEqual(['existing · default', 'new-a', 'new-b'])
        expect(checkbox('new-a').disabled).toBe(true); expect(button('Add selected models (0)').disabled).toBe(true)
        expect({ stored, source }).toEqual(before); expect(saveMock).not.toHaveBeenCalled(); expect(testMock).not.toHaveBeenCalled()
        await click('Save changes')
        expect(list()).toBeNull(); expect(saveMock).toHaveBeenCalledTimes(1)
        expect(stored.providers[0]!.models[0]).toEqual(initial().providers[0]!.models[0])
        expect(stored.providers[0]!.models.slice(1)).toEqual(['new-a', 'new-b'].map(id => ({ id, generationPreferences: { reasoning: { mode: 'provider-default' } } })))
        expect(stored.providers[0]!.defaultModelId).toBe('existing'); expect(stored.providers[0]!.name).toBe('Latest name')
        expect(stored.actions).toEqual(initial().actions); expect(stored.revision).toBe(1); expect(source).toEqual(before.source)
    })
    it('can discover with no Provider name or model and replaces a pristine new placeholder before Save', async () => {
        await render(); await click('Add provider')
        await input('Provider name', ''); await act(async () => changeSelect('Endpoint', 'custom'))
        await input('Base URL', 'http://127.0.0.1:4000/v1'); await input('API key', 'synthetic-new')
        expect(field('Model ID').value).toBe(''); expect(saveMock).not.toHaveBeenCalled()
        await discover(); await complete(['first-new', 'second-new'])
        await select('second-new'); await select('first-new'); await click('Add selected models (2)')
        expect(configuredIds()).toEqual(['first-new · default', 'second-new']); expect(field('Model ID').value).toBe('first-new')
        await input('Provider name', 'Discovered provider'); await click('Save changes')
        const provider = stored.providers.find(provider => provider.id === 'created-provider')!
        expect(provider.defaultModelId).toBe('first-new'); expect(provider.models.map(model => model.id)).toEqual(['first-new', 'second-new'])
    })
    it.each(['Protocol', 'Endpoint', 'Base URL', 'API key'])('changing %s away and back in one tick cannot revive a late result', async label => {
        await render(); await discover()
        const previous = requests[0]!
        await act(async () => {
            if (label === 'Protocol') { changeSelect(label, 'openai-responses'); changeSelect(label, 'openai-chat') }
            else if (label === 'Endpoint') { changeSelect(label, 'standard'); changeSelect(label, 'custom') }
            else { const old = field(label).value; changeInput(label, old + '-different'); changeInput(label, old) }
        })
        expect(previous.signal.aborted).toBe(true); expect(list()).toBeNull()
        await click('Discover models'); await complete(['late-old'], 0)
        expect(button('Discover models').disabled).toBe(true); expect(element.textContent).not.toContain('late-old')
        await complete(['current-new'], 1)
        expect(checkbox('current-new').disabled).toBe(false); expect(configuredIds()).toEqual(['existing · default'])
    })
    it('old reject/finally cannot clear a new loading attempt after Cancel', async () => {
        await render(); await discover(); await click('Cancel'); expect(requests[0]!.signal.aborted).toBe(true)
        await discover(); await act(async () => requests[0]!.reply.reject(new Error('private-old-error')))
        expect(button('Discover models').disabled).toBe(true); expect(element.textContent).toContain('Getting model IDs…')
        await complete(['current'], 1); expect(checkbox('current').disabled).toBe(false)
        expect(element.textContent).not.toContain('private-old-error')
    })
    it.each(['section', 'provider', 'delete', 'new-provider'] as const)('%s synchronously retires old results', async change => {
        await render(); await click('Discover models')
        if (change === 'section') await click('Actions')
        if (change === 'provider') await act(async () => changeSelect('Provider', 'second'))
        if (change === 'delete') await click('Delete provider')
        if (change === 'new-provider') await click('Add provider')
        expect(requests[0]!.signal.aborted).toBe(true); await complete(['late-old'])
        expect(element.textContent).not.toContain('late-old'); expect(list()).toBeNull()
    })
    it('a same-tick Section transition gates an old Discover control before React unmounts it', async () => {
        await render(); const discover = button('Discover models')
        await act(async () => { button('Actions').click(); discover.click() })
        expect(discoverMock).not.toHaveBeenCalled()
    })
    it('Save reserves its mutation and aborts discovery before its first await; failure keeps current edits', async () => {
        await render(); await input('Provider name', 'Unsaved latest'); await discover()
        const save = modelsDeferred<Settings>(); props.settings.save = vi.fn(() => save.promise)
        await act(async () => { button('Save changes').click(); button('Discover models').click() })
        expect(requests[0]!.signal.aborted).toBe(true); expect(discoverMock).toHaveBeenCalledTimes(1)
        await complete(['late-old']); await act(async () => save.reject(new Error('private-save-error')))
        expect(list()).toBeNull(); expect(field('Provider name').value).toBe('Unsaved latest')
        expect(element.textContent).toContain('Your edits are still here'); expect(element.textContent).not.toContain('private-save-error')
        expect(configuredIds()).toEqual(['existing · default']); expect(stored).toEqual(initial())
    })
    it('does not save while the packaged model catalog is unreadable, here or in the worker, and keeps the edits', async () => {
        // Only the worker reads the catalog again, so only its failure asks for another try.
        const reopen = 'so nothing can be saved. Reopen Settings', text = 'so nothing was saved. Try again'
        props.packagedCatalog = undefined
        await render(); await input('Provider name', 'Unsaved latest'); await click('Save changes')
        expect(element.textContent).toContain(reopen); expect(element.textContent).not.toContain('Try again'); expect(saveMock).not.toHaveBeenCalled(); expect(field('Provider name').value).toBe('Unsaved latest')
        props.packagedCatalog = TEST_PACKAGED_CATALOG
        saveMock.mockRejectedValueOnce(new RequestError({ code: 'STORAGE_FAILED', message: 'private', retryable: true, reason: 'packaged-catalog' }))
        await render(); await click('Save changes')
        expect(saveMock).toHaveBeenCalledOnce(); expect(element.textContent).toContain(text); expect(field('Provider name').value).toBe('Unsaved latest'); expect(stored).toEqual(initial())
        await click('Save changes')
        expect(element.textContent).not.toContain(text); expect(stored.providers[0]!.name).toBe('Unsaved latest')
    })
    it('Reload/adopt retires even an identical connection and does not auto discover', async () => {
        await render(); await input('Provider name', 'Dirty')
        await act(async () => { for (const listener of listeners) listener() })
        await discover(); await click('Discard edits & load latest'); expect(requests[0]!.signal.aborted).toBe(true)
        await complete(['late-old']); expect(list()).toBeNull(); expect(field('Provider name').value).toBe('First')
        expect(discoverMock).toHaveBeenCalledTimes(1); expect(saveMock).not.toHaveBeenCalled()
    })
    it('manual model editing keeps the current connection list and Add reads the latest manual ID', async () => {
        await render(); await discover(); await complete(['existing', 'new-a', 'new-b'])
        await select('new-a'); await select('new-b'); await input('Model ID', 'new-a')
        expect(list()).not.toBeNull(); expect(checkbox('new-a').disabled).toBe(true)
        await click('Add selected models (1)')
        expect(configuredIds()).toEqual(['new-a · default', 'new-b']); expect(discoverMock).toHaveBeenCalledTimes(1)
        await click('Save changes'); expect(stored.providers[0]!.models[0]!.generationPreferences.temperature).toBe(0.4)
    })
    it('sets the wait time of the model being edited; the default leaves nothing behind', async () => {
        await render(); await click('Add model'); await input('Model ID', 'slow')
        await act(async () => changeSelect('Response wait time', '300')); await click('Save changes')
        expect(stored.providers[0]!.models.map(model => model.idleTimeoutSeconds)).toEqual([undefined, 300])
        expect(button('Save changes').disabled).toBe(true)
        await act(async () => changeSelect('Response wait time', '')); expect(button('Save changes').disabled).toBe(false)
        await act(async () => changeSelect('Response wait time', '300')); expect(button('Save changes').disabled).toBe(true)
        await act(async () => changeSelect('Response wait time', '')); await click('Save changes')
        expect(stored.providers[0]!.models[1]).not.toHaveProperty('idleTimeoutSeconds')
    })
    it('search and 50-row local pages keep explicit selections without network or default changes', async () => {
        await render(); await discover(); const ids = Array.from({ length: 105 }, (_, index) => `model-${index}`)
        await complete(ids, 0, true)
        expect(list()!.querySelectorAll('li').length).toBe(50); expect(element.textContent).toContain('This list was limited')
        await select('model-1'); await click('Next'); await select('model-99'); await click('Previous')
        expect(checkbox('model-1').checked).toBe(true); expect(button('Add selected models (2)').disabled).toBe(false)
        expect(element.querySelector<HTMLInputElement>('.model-discovery input[type="search"]')!.placeholder).toBe('Search model IDs')
        await input('Search model IDs', 'MODEL-99'); expect(list()!.querySelectorAll('li').length).toBe(1); expect(checkbox('model-99').checked).toBe(true)
        await input('Search model IDs', 'missing'); expect(element.textContent).toContain('No matching model IDs.')
        expect(discoverMock).toHaveBeenCalledTimes(1); expect(stored).toEqual(initial())
        await input('Search model IDs', ''); await click('Add selected models (2)')
        expect(configuredIds()).toEqual(['existing · default', 'model-1', 'model-99'])
    })
    it('a latest manual model can exhaust capacity without partially adding an earlier selection', async () => {
        stored.providers[0]!.models.push(...Array.from({ length: 47 }, (_, index) => ({ id: `existing-${index}`, generationPreferences: { reasoning: { mode: 'provider-default' as const } } })))
        await render(); await discover(); await complete(['new-a', 'new-b', 'new-c'])
        await select('new-a'); await select('new-b'); expect(checkbox('new-c').disabled).toBe(true)
        await click('Add model'); expect(list()).not.toBeNull(); expect(configuredIds().length).toBe(49)
        await click('Add selected models (2)')
        expect(element.textContent).toContain('A provider can have up to 50 models'); expect(configuredIds().length).toBe(49)
        expect(configuredIds()).not.toContain('new-a'); expect(saveMock).not.toHaveBeenCalled()
    })
    it.each(['modelsClient', 'settings'] as const)('actual %s replacement hides old results and blocks late callbacks', async changed => {
        await render(); await input('Provider name', 'Dirty current'); await discover(); const previous = requests[0]!
        if (changed === 'modelsClient') props.modelsClient = { discover: vi.fn(async () => ({ modelIds: ['fresh-client'], truncated: false })) }
        if (changed === 'settings') props.settings = { ...props.settings, load: vi.fn(async () => initial()) }
        await render(); expect(previous.signal.aborted).toBe(true); expect(list()).toBeNull()
        await complete(['late-source']); expect(element.textContent).not.toContain('late-source')
        expect(testMock).not.toHaveBeenCalled()
    })
    it('StrictMode and an independent unmount life cannot adopt an old discovery', async () => {
        await render(true); await click('Discover models')
        await act(async () => { root.unmount(); mounted = false })
        root = createRoot(element); mounted = true; await render(true)
        await complete(['late-unmounted'])
        expect(list()).toBeNull(); expect(button('Discover models').disabled).toBe(false)
        expect(element.textContent).not.toContain('late-unmounted'); expect(discoverMock).toHaveBeenCalledTimes(1)
    })
    it.each(['models-list-unavailable', 'models-response-invalid', 'models-timeout-total'] as const)('current %s failure stays local and leaves manual input and stored data intact', async reason => {
        await render(); await discover()
        await act(async () => requests[0]!.reply.reject(new RequestError({ code: reason === 'models-timeout-total' ? 'REQUEST_TIMEOUT' : 'CONFIG_INVALID', reason, retryable: true, message: 'private-provider-message' })))
        expect(list()).toBeNull(); expect(field('Model ID').value).toBe('existing'); expect(button('Discover models').disabled).toBe(false)
        expect(element.textContent).not.toContain('private-provider-message'); expect(saveMock).not.toHaveBeenCalled(); expect(stored).toEqual(initial())
        if (reason === 'models-list-unavailable') expect(element.textContent).toContain('This service did not provide a model list')
        await input('Model ID', 'manual-id'); expect(field('Model ID').value).toBe('manual-id')
    })
    it('invalid connection fails locally before any request while model/name incompleteness is allowed', async () => {
        await render(); await input('Base URL', 'http://public.example.com'); await click('Discover models')
        expect(discoverMock).not.toHaveBeenCalled()
        expect(element.textContent).toContain('Check the protocol, endpoint, base URL and API key')
    })
})

describe('Options provider picker starts on the default provider', () => {
    const picker = () => element.querySelector('button[role="combobox"][aria-label="Provider"]')!.textContent

    it('opens the default provider although another one is listed first', async () => {
        stored.defaultProviderId = 'second'
        await render()
        expect(picker()).toContain('Second'); expect(field('Provider name').value).toBe('Second')
        await click('Test connection')
        expect(testMock).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'second' }), expect.anything())
    })

    it('keeps the provider chosen by hand when newer settings arrive', async () => {
        stored.defaultProviderId = 'second'
        await render(); await act(async () => changeSelect('Provider', 'first'))
        stored = { ...stored, revision: stored.revision + 1 }
        await act(async () => { for (const listener of listeners) listener() })
        expect(field('Provider name').value).toBe('First')
    })

    it('returns to the default provider after deleting another one, and to the first one after deleting the default', async () => {
        stored.providers.push({ ...structuredClone(stored.providers[1]!), id: 'third', name: 'Third' })
        stored.defaultProviderId = 'second'
        await render(); await act(async () => changeSelect('Provider', 'third'))
        await click('Delete provider'); expect(field('Provider name').value).toBe('Second')
        await click('Delete provider'); expect(field('Provider name').value).toBe('First')
    })
})

describe('Options service presets and connection hints', () => {
    const value = (label: string) => element.querySelector(`button[role="combobox"][aria-label="${label}"]`)?.getAttribute('data-value')
    const described = (label: string) => document.getElementById(element.querySelector(`button[role="combobox"][aria-label="${label}"]`)?.getAttribute('aria-describedby') ?? '')?.textContent
    const choose = async (label: string, next: string) => { await act(async () => changeSelect(label, next)) }

    it('a new provider starts at Service; choosing one fills in the connection and saves it with the key and model', async () => {
        await render(); button('Add provider').focus(); await click('Add provider')
        expect(document.activeElement?.id).toBe('provider-vendor'); expect(value('Service')).toBe('openai')
        // The name belongs to the service shown, from the start and after every change.
        expect(field('Provider name').value).toBe('OpenAI')
        await choose('Service', 'custom'); expect(field('Provider name').value).toBe('New provider')
        await input('API key', 'sk-kept'); await choose('Service', 'glm-cn')
        expect([value('Service'), value('Protocol'), value('Endpoint'), field('Base URL').value, field('Provider name').value, field('API key').value])
            .toEqual(['glm-cn', 'openai-chat', 'custom', 'https://open.bigmodel.cn/api/paas/v4', 'GLM (China)', 'sk-kept'])
        expect(described('Service')).toContain('Fills in the protocol'); expect(described('Protocol')).toContain('most widely supported'); expect(described('Endpoint')).toContain('OpenAI-compatible services')
        expect(element.textContent).toContain('Create a key at bigmodel.cn.')
        expect(field('Model ID').placeholder).toBe('Enter a model ID, or use Discover models')
        await input('Model ID', 'glm-5.4'); await click('Save changes')
        expect(stored.providers[2]).toEqual({ id: 'created-provider', name: 'GLM (China)', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'sk-kept', defaultModelId: 'glm-5.4', models: [{ id: 'glm-5.4', generationPreferences: { reasoning: { mode: 'provider-default' } } }] })
    })
    it('keeps a name the user gave, follows edits back to Custom, and Custom clears the address', async () => {
        await render(); expect(value('Service')).toBe('custom')
        await choose('Service', 'deepseek'); expect(field('Provider name').value).toBe('First')
        await input('Base URL', 'https://api.deepseek.com/'); expect(value('Service')).toBe('deepseek')
        await input('Base URL', 'https://api.deepseek.com/beta'); expect(value('Service')).toBe('custom')
        await input('Base URL', 'https://api.deepseek.com'); await choose('Service', 'custom')
        expect([value('Service'), value('Endpoint'), field('Base URL').value, field('Provider name').value]).toEqual(['custom', 'custom', '', 'First'])
    })
    it('a preset address stays with compatible endpoints and gives way to an official one; a typed address always stays', async () => {
        await render(); await choose('Service', 'deepseek'); await choose('Protocol', 'anthropic-messages')
        expect([value('Endpoint'), field('Base URL').value, value('Service')]).toEqual(['custom', 'https://api.deepseek.com', 'custom'])
        await choose('Service', 'deepseek'); await choose('Endpoint', 'azure')
        expect([field('Base URL').value, value('Service')]).toEqual(['', 'azure']); expect(field('Base URL').placeholder).toContain('.openai.azure.com/openai/v1')
        await input('Base URL', 'https://mine.openai.azure.com/openai/v1'); await choose('Endpoint', 'custom')
        expect(field('Base URL').value).toBe('https://mine.openai.azure.com/openai/v1')
        await choose('Endpoint', 'azure'); expect(field('Base URL').value).toBe('https://mine.openai.azure.com/openai/v1')
        await choose('Service', 'deepseek'); await choose('Endpoint', 'standard')
        expect([field('Base URL').value, value('Service')]).toEqual(['https://api.openai.com/v1', 'openai'])
    })
})

describe('Options answers to a model no catalog knows', () => {
    const notice = () => element.querySelector<HTMLElement>('.unknown-model')
    const reasoning = () => element.querySelector<HTMLButtonElement>('.model-editor .preferences [role="combobox"]')!
    const models = (id: string) => ({ zhipuai: { models: { [id]: { id, reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high'] }], temperature: true, modalities: { output: ['text'] }, limit: { output: 131072 } } } } })
    let answer: ReturnType<typeof modelsDeferred<Response>>
    beforeEach(() => {
        stored.defaultProviderId = 'second'
        answer = modelsDeferred<Response>()
        props.catalog.save = vi.fn<AppProps['catalog']['save']>(async snapshot => snapshot)
        props.catalogOptions = { fetch: vi.fn<typeof globalThis.fetch>(() => answer.promise), now: () => new Date('2026-12-26T00:00:00Z') }
    })
    const update = async () => { button('Update model catalog').focus(); await click('Update model catalog') }

    it('shows nothing while the catalog loads, without a model ID, or for a known or customized model', async () => {
        const load = modelsDeferred<undefined>()
        props.catalog.load = () => load.promise
        await render(); expect(notice()).toBeNull()
        await act(async () => load.resolve(undefined)); expect(notice()?.textContent).toContain('This model is not recognized. Update the model catalog or customize it.')
        await input('Model ID', ' '); expect(notice()).toBeNull()
        await input('Model ID', 'gpt-4.1'); expect(notice()).toBeNull()
        await act(async () => changeSelect('Provider', 'first')); expect(notice()).toBeNull()
        expect(vi.mocked(props.catalogOptions!.fetch!)).not.toHaveBeenCalled()
    })
    it('updating the catalog brings the reasoning levels and moves focus to them', async () => {
        await render(); await input('Model ID', 'glm-5.4'); await update()
        expect(button('Updating…').disabled).toBe(true); expect(button('Refreshing…').disabled).toBe(true)
        await act(async () => answer.resolve(Response.json(models('glm-5.4'))))
        expect(notice()).toBeNull(); expect(document.activeElement).toBe(reasoning())
        expect(element.querySelector('.catalog-section [role="status"]')?.textContent).toBe('Catalog updated.')
        await act(async () => changeSelect('Reasoning', 'effort:high'))
    })
    it('says so when the updated catalog still lacks the model, and hands focus back', async () => {
        await render(); await update()
        await act(async () => answer.resolve(Response.json(models('glm-5.4'))))
        expect(notice()?.textContent).toContain('up to date and still does not include this model'); expect(document.activeElement).toBe(button('Update model catalog'))
    })
    it('offers another try after a failure, announced once by the catalog card', async () => {
        await render(); await update()
        await act(async () => answer.reject(new TypeError('offline')))
        expect(notice()?.textContent).toContain('not available right now'); expect(notice()?.querySelector('[role]')).toBeNull()
        expect(element.querySelectorAll('.catalog-section [role="alert"]')).toHaveLength(1)
        expect(document.activeElement).toBe(button('Update model catalog')); expect(button('Update model catalog').disabled).toBe(false)
    })
    it('leaves focus where the user moved it during the update', async () => {
        await render(); await input('Model ID', 'glm-5.4'); await update(); field('Provider name').focus()
        await act(async () => answer.resolve(Response.json(models('glm-5.4'))))
        expect(notice()).toBeNull(); expect(document.activeElement).toBe(field('Provider name'))
    })
    it('Customize opens a conservative profile and lands on its title; Reset brings the notice back', async () => {
        await render(); button('Customize capabilities').focus(); await click('Customize capabilities')
        const details = element.querySelector<HTMLDetailsElement>('.capability-editor')!
        expect(notice()).toBeNull(); expect(details.open).toBe(true); expect(document.activeElement).toBe(details.querySelector('summary'))
        await click('Save changes')
        expect(stored.providers[1]!.models[0]!.capabilities).toEqual(expect.objectContaining({ parameterStyle: 'none', reasoning: { kind: 'unsupported' } }))
        await act(async () => details.querySelector<HTMLButtonElement>('.capability-reset')!.click()); expect(notice()).not.toBeNull()
    })
})

describe('Options provider connection without runtime authorization', () => {
    const cancel = async () => { button('Cancel').focus(); await click('Cancel') }

    it('shows no origin authorization controls and saves with one plain Save', async () => {
        await render(); await input('Provider name', 'Explicit saved name')
        expect(element.querySelector('.permission-tools')).toBeNull()
        for (const text of ['Save and authorize', 'Authorize now', 'Origin authorized', 'Origin not authorized', 'origin permission']) expect(element.textContent).not.toContain(text)
        await click('Save changes')
        expect(stored.providers[0]!.name).toBe('Explicit saved name'); expect(saveMock).toHaveBeenCalledTimes(1)
        expect(discoverMock).not.toHaveBeenCalled(); expect(testMock).not.toHaveBeenCalled()
    })

    it('Cancel during GET refuses late models and restores manual editing', async () => {
        await render(); await discover()
        await cancel(); expect(requests[0]!.signal.aborted).toBe(true)
        await complete(['late-cancelled-model'])
        expect(list()).toBeNull(); expect(element.textContent).not.toContain('late-cancelled-model')
        expect(document.activeElement).toBe(button('Discover models'))
        await input('Model ID', 'manual-current'); expect(field('Model ID').value).toBe('manual-current')
        expect(saveMock).not.toHaveBeenCalled(); expect(testMock).not.toHaveBeenCalled()
        expect(stored).toEqual(initial())
    })

    it('a new explicit discovery after Cancel adopts only its own result', async () => {
        await render(); await click('Discover models'); await cancel()
        await click('Discover models')
        await complete(['old-cancelled-model'], 0); await complete(['new-explicit-model'], 1)
        expect(element.textContent).not.toContain('old-cancelled-model')
        expect(checkbox('new-explicit-model').checked).toBe(false)
        expect(discoverMock).toHaveBeenCalledTimes(2); expect(saveMock).not.toHaveBeenCalled()
    })

    it('Test connection sends the provider as filled in, once per click and without saving', async () => {
        await render()
        await act(async () => { button('Test connection').click(); button('Test connection').click() })
        expect(testMock).toHaveBeenCalledTimes(1)
        expect(testMock.mock.calls[0]?.[0]).toEqual(initial().providers[0])
        await act(async () => { testMock.mock.calls[0]![1].onCompleted({ text: 'Hello' }) })
        expect(element.textContent).toContain('Connection successful')
        await input('API key', 'typed-key'); await input('Base URL', 'http://127.0.0.1:5000/v1')
        // The result belongs to what was tested; any edit clears it.
        expect(element.textContent).not.toContain('Connection successful')
        expect(button('Save changes').disabled).toBe(false)
        await click('Test connection')
        expect(testMock).toHaveBeenCalledTimes(2)
        expect(testMock.mock.calls[1]?.[0]).toMatchObject({ id: 'first', apiKey: 'typed-key', baseUrl: 'http://127.0.0.1:5000/v1' })
        expect(saveMock).not.toHaveBeenCalled(); expect(discoverMock).not.toHaveBeenCalled()
        expect(stored).toEqual(initial())
    })

    it('tests the model being edited, allows another choice, and waits for a model ID', async () => {
        await render()
        const chosen = () => element.querySelector('button[role="combobox"][aria-label="Test model"]')?.textContent
        const tested = () => testMock.mock.calls.at(-1)![0].models.map(model => model.id)
        await click('Add model')
        expect(chosen()).toBe('New model'); expect(button('Test connection').disabled).toBe(true)
        await input('Model ID', 'typed-model')
        expect(chosen()).toBe('typed-model')
        await click('Test connection')
        expect(tested()).toEqual(['typed-model']); expect(testMock.mock.calls[0]![0].defaultModelId).toBe('typed-model')
        await act(async () => changeSelect('Test model', '0'))
        expect(element.textContent).not.toContain('Testing…'); expect(field('Model ID').value).toBe('typed-model')
        await click('Test connection')
        expect(tested()).toEqual(['existing'])
        await click('Remove model typed-model')
        expect(chosen()).toBe('existing')
    })

    it('selects the row made default, and removes other rows without leaving the model being edited', async () => {
        await render(); await discover(); await complete(['first', 'second', 'third'])
        for (const id of ['first', 'second', 'third']) await select(id)
        await click('Add selected models (3)')
        expect(configuredIds()).toEqual(['existing · default', 'first', 'second', 'third'])
        const row = (id: string) => [...element.querySelectorAll<HTMLElement>('.model-row')].find(node => node.textContent.startsWith(id))!.querySelector<HTMLButtonElement>('.model-select')!
        const chosen = () => element.querySelector('button[role="combobox"][aria-label="Test model"]')?.textContent
        await act(async () => { row('second').click() })
        expect(field('Model ID').value).toBe('second')

        const setDefault = button('Set as default: third'); setDefault.focus(); await act(async () => { setDefault.click() })
        expect(configuredIds()).toEqual(['existing', 'first', 'second', 'third · default'])
        expect(document.activeElement).toBe(row('third')); expect(row('third').getAttribute('aria-pressed')).toBe('true')
        expect(field('Model ID').value).toBe('third'); expect(chosen()).toBe('third')
        await act(async () => { row('second').click() })

        const remove = button('Remove model first'); remove.focus(); await act(async () => { remove.click() })
        expect(configuredIds()).toEqual(['existing', 'second', 'third · default'])
        expect(document.activeElement).toBe(row('second')); expect(field('Model ID').value).toBe('second'); expect(chosen()).toBe('second')

        await click('Remove model third')
        expect(configuredIds()).toEqual(['existing · default', 'second']); expect(field('Model ID').value).toBe('second')
        await click('Remove model second')
        expect(configuredIds()).toEqual(['existing · default']); expect(field('Model ID').value).toBe('existing')
        expect(button('Remove model existing').disabled).toBe(true)

        await click('Add model')
        expect(button('Set as default: New model').disabled).toBe(true)
        expect(saveMock).not.toHaveBeenCalled()
    })

    it('ignores unrelated gaps, but reports invalid values without a request', async () => {
        await render()
        await input('Provider name', '')
        await click('Test connection')
        expect(testMock).toHaveBeenCalledTimes(1)
        await input('Base URL', '')
        await click('Test connection')
        expect(testMock).toHaveBeenCalledTimes(1)
        expect(element.querySelector('.connection-test [role="alert"]')?.textContent).toContain('Check the Base URL')
    })

    it('mentions saving only next to the models being added', async () => {
        await render()
        expect(element.textContent).not.toContain('Added models take effect after you save.')
        await discover(); await complete()
        expect(button('Add selected models (0)').parentElement?.textContent).toContain('Added models take effect after you save.')
    })

    it('an old provider’s probe cannot settle a newer provider’s test', async () => {
        await render(); await click('Test connection')
        const old = testMock.mock.calls[0]![1]
        await act(async () => changeSelect('Provider', 'second'))
        await click('Test connection')
        expect(testMock).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'second', defaultModelId: 'second-model' }), expect.anything())
        await act(async () => { old.onCompleted({ text: 'late' }) })
        expect(element.textContent).not.toContain('Connection successful')
        expect(button('Stop test')).toBeDefined()
    })

    it('stops a running probe and ignores its late success and failure during a new test', async () => {
        const stop = vi.fn()
        testMock.mockReturnValue({ requestId: 'probe', cancel: stop })
        await render(); await click('Test connection')
        button('Stop test').focus(); await click('Stop test')
        const old = testMock.mock.calls[0]![1]
        expect(stop).toHaveBeenCalledTimes(1)
        expect(document.activeElement).toBe(button('Test connection'))
        expect(element.textContent).toContain('Connection test stopped.')
        await click('Test connection')
        const current = testMock.mock.calls[1]![1]
        await act(async () => { old.onCompleted({ text: 'late' }); old.onFailed({ code: 'NETWORK_FAILED', message: 'late', retryable: true }) })
        expect(button('Stop test')).toBeDefined()
        expect(element.querySelector('[data-code="NETWORK_FAILED"]')).toBeNull()
        await act(async () => current.onFailed({ code: 'NETWORK_FAILED', message: 'current', retryable: true }))
        expect(element.querySelector('[data-code="NETWORK_FAILED"]')).not.toBeNull()
        expect(button('Test connection').disabled).toBe(false)
    })
})
