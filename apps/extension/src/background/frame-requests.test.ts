import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import { setImmediate as nextTask } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { workbenchSessionKey } from '@limid/contracts'
import type { ModelCatalogs } from '@limid/model-capabilities'
import { createChromeFrameContext } from '../platform/chrome/frames/chrome-frame-context'
import { contentSender } from '../test-utils/frames'
import { fakeStorageArea, FakePort, memoryHistory, memorySettings, memoryVocabulary, sseFrames, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import { createContextMenuClickHandler, TRANSLATE_SELECTION_MENU_ID } from './context-menu-handler'
import { requireEnabledFrame } from './frame-source'
import { historySurfaceForSender } from './history-handler'
import { createManagementHandler } from './management-handler'
import { createRuntimeRequestHandler } from './runtime-request-handler'
import { createSitePolicyHandler } from './site-policy-handler'
import { handleTranslationPort } from './translation-port-handler'
import { createVocabularyHandler } from './vocabulary-handler'
import { createWorkbenchHandler } from './workbench-handler'

const node = (frameId: number, url: string, parentFrameId = -1) => ({ frameId, url, parentFrameId, documentId: 'doc-' + String(frameId),
    ...(parentFrameId >= 0 ? { parentDocumentId: 'doc-' + String(parentFrameId) } : {}), documentLifecycle: 'active', errorOccurred: false })
const source = contentSender('about:srcdoc#child', { origin: 'https://embed.example', frameId: 4, documentId: 'doc-4', tab: { id: 1, windowId: 7 } })
const start = { version: 1, type: 'translation.start', requestId: 'r', payload: { text: 'Selected words', sourceLanguage: 'en', targetLanguage: 'ja' } }
function setup() {
    let snapshot = [node(0, 'https://reader.example/book'), node(2, 'https://embed.example/article', 0), node(4, source.url!, 2)]
    const frames = createChromeFrameContext({ getAllFrames: async () => snapshot, getFrame: async target => snapshot.find(row => row.frameId === target.frameId) }, 'ext')
    const settings = memorySettings({ ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, overrides: [
        { pattern: 'reader.example', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'polish', theme: 'dark', inputControls: false, autoOpen: true },
        { pattern: 'embed.example', sourceLanguage: 'auto', theme: 'system', inputControls: true, autoOpen: false },
    ] } })
    const vocabulary = memoryVocabulary()
    const session = fakeStorageArea()
    const deps = { extensionId: 'ext', frames, settings }
    const policy = createSitePolicyHandler({ ...deps, position: { load: async () => undefined }, accepted: async () => true })
    const runtime = createRuntimeRequestHandler({ ...deps, openOptionsPage: async () => undefined })
    return { ...deps, snapshot: () => snapshot, replace: (next: typeof snapshot) => { snapshot = next }, policy, runtime, vocabulary, session }
}

describe('native frame requests and narrow capabilities', () => {
    it('uses the same ancestry for policy, projection and precise menu defaults without publishing identity', async () => {
        const t = setup()
        expect(await t.policy({ version: 1, type: 'site-policy.get' }, source)).toMatchObject({ payload: { enabled: true, theme: 'system', inputControls: true, autoOpen: false } })
        const projection = await t.runtime.handle({ version: 1, type: 'settings.projection.get' }, source)
        expect(projection).toMatchObject({ payload: { translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'ja' }, pageAction: { id: 'polish' } } })
        for (const secret of ['reader.example', 'embed.example', 'doc-', 'frameId', 'sites', 'sk-test-secret']) expect(JSON.stringify(projection)).not.toContain(secret)
        const snapshots: unknown[] = []
        const selection = vi.fn(async () => ({ text: 'Line one\nLine two', truncated: false }))
        const opened = vi.fn(async () => undefined)
        const click = createContextMenuClickHandler({ settings: t.settings, frames: t.frames, openPanel: opened, enqueueHandoff: async (_window, snapshot) => { snapshots.push(snapshot) }, log: () => undefined, kernel: { requestSelection: selection } })
        const pending = click({ menuItemId: TRANSLATE_SELECTION_MENU_ID, selectionText: 'Line one Line two', frameId: 4, frameUrl: source.url }, { id: 1, windowId: 7 })
        expect(opened).toHaveBeenCalledWith(7)
        expect(selection).not.toHaveBeenCalled()
        await pending
        expect(selection).toHaveBeenCalledWith({ tabId: 1, frameId: 4, documentId: 'doc-4' })
        expect(snapshots).toMatchObject([{ text: 'Line one\nLine two', sourceLanguage: 'auto', targetLanguage: 'ja', actionId: 'translate', status: 'idle' }])
    })
    it('gives inherited documents the existing Quick vocabulary/history surface and preserves synchronous handoff', async () => {
        const t = setup()
        const words = createVocabularyHandler({ ...t, repository: t.vocabulary })
        expect(historySurfaceForSender(source, 'ext')).toBe('quick')
        expect(await words({ version: 1, type: 'vocabulary.collect', payload: { term: 'hello', description: '你好', sourceLanguage: 'en', targetLanguage: 'ja' } }, source)).toMatchObject({ type: 'vocabulary.item' })
        for (const type of ['vocabulary.list', 'vocabulary.stats', 'vocabulary.import']) expect(words({ version: 1, type, payload: { limit: 10, items: [] } }, source)).toBeUndefined()
        expect(createManagementHandler(t.settings, 'ext', () => Promise.resolve({}))({ version: 1, type: 'management.settings.get' }, source)).toBeUndefined()
        const opened = vi.fn(async () => undefined)
        const handoff = createWorkbenchHandler({ ...t, openPanel: opened, createId: () => 'handoff' })
        expect(handoff({ version: 1, type: 'workbench.settings.get' }, source)).toBeUndefined()
        const pending = handoff({ version: 1, type: 'workbench.handoff', payload: { text: 'hello', result: '你好', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', status: 'completed', outputRenderingFormat: 'text' } }, source)
        expect(opened).toHaveBeenCalledWith(7)
        expect(t.session.data[workbenchSessionKey(7)]).toBeUndefined()
        await pending
        expect(t.session.data[workbenchSessionKey(7)]).toMatchObject({ pending: { snapshot: { text: 'hello', result: '你好' } } })
    })
    it('rejects opaque or unclassified sources without starting the Panel or a wide projection', () => {
        const t = setup()
        const opened = vi.fn(async () => undefined)
        const handoff = createWorkbenchHandler({ ...t, openPanel: opened, createId: () => 'h' })
        for (const sender of [{ ...source, origin: 'null' }, { ...source, documentId: undefined }, { ...source, tab: { windowId: 7 } }]) {
            expect(t.policy({ version: 1, type: 'site-policy.get' }, sender)).toBeUndefined()
            expect(t.runtime.handle({ version: 1, type: 'settings.projection.get' }, sender)).toBeUndefined()
            expect(handoff({ version: 1, type: 'workbench.handoff', payload: { text: 'hello', result: '', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', status: 'idle', outputRenderingFormat: 'inherit' } }, sender)).toBeUndefined()
            expect(historySurfaceForSender(sender, 'ext')).toBeUndefined()
        }
        expect(opened).not.toHaveBeenCalled()
    })
    it('keeps unavailable identity disabled even when Settings cannot be loaded; only proved identities get manual Settings fallback', async () => {
        const t = setup()
        const load = vi.fn(async () => { throw new Error('secret configuration') })
        const policy = createSitePolicyHandler({ ...t, settings: { load }, position: { load: async () => undefined }, accepted: async () => true })
        expect(await policy({ version: 1, type: 'site-policy.get' }, source)).toMatchObject({ payload: { enabled: true, autoOpen: false } })
        t.replace([])
        load.mockClear()
        expect(await policy({ version: 1, type: 'site-policy.get' }, source)).toMatchObject({ payload: { enabled: false, autoOpen: false } })
        expect(load).not.toHaveBeenCalled()
        expect(await t.runtime.handle({ version: 1, type: 'settings.projection.get' }, source)).toMatchObject({ type: 'error', payload: { error: { code: 'UNKNOWN', reason: 'frame-context-unavailable', retryable: true } } })
    })
    it.each(['ancestor-excluded', 'document-replaced'] as const)('re-checks %s at fetch and writes no Provider/history/vocabulary data', async kind => {
        const t = setup(), port = new FakePort(), history = memoryHistory()
        const fetch = vi.fn(async () => streamResponse(sseFrames(['result'])))
        let release!: () => void
        const catalogs = () => new Promise<ModelCatalogs>(resolve => { release = () => resolve({}) })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: t.settings, catalogs, fetch, validateSource: signal => requireEnabledFrame(t.frames, t.settings, source, signal), history, historySurface: 'quick', vocabulary: t.vocabulary })
        port.receive(start)
        await vi.waitFor(() => expect(release).toBeDefined())
        if (kind === 'ancestor-excluded') { const settings = await t.settings.load(); await t.settings.save({ ...settings, sites: { ...settings.sites, excluded: ['reader.example'] } }) }
        else t.replace(t.snapshot().map(row => row.frameId === 4 ? { ...row, documentId: 'new' } : row))
        release()
        expect(await port.waitForTerminal('r')).toMatchObject({ type: 'translation.failed', payload: { error: { reason: kind === 'ancestor-excluded' ? 'site-policy-disabled' : 'frame-context-unavailable' } } })
        expect(fetch).not.toHaveBeenCalled()
        expect(history.items).toEqual([])
        expect(t.vocabulary.items).toEqual([])
    })
    it.each(['cancel', 'disconnect'] as const)('does not fetch after %s while the new native validation await is pending', async kind => {
        const t = setup(), port = new FakePort(), history = memoryHistory()
        let release!: () => void
        const validation = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
        const fetch = vi.fn(async () => streamResponse(sseFrames(['result'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: t.settings, fetch, validateSource: validation, history, historySurface: 'quick', vocabulary: t.vocabulary })
        port.receive(start)
        await vi.waitFor(() => expect(validation).toHaveBeenCalledOnce())
        if (kind === 'cancel') port.receive({ version: 1, type: 'translation.cancel', requestId: 'r' })
        else port.disconnect()
        release()
        if (kind === 'cancel') expect(await port.waitForTerminal('r')).toMatchObject({ type: 'translation.cancelled' })
        else await nextTask()
        expect(fetch).not.toHaveBeenCalled()
        expect(history.items).toEqual([])
        expect(t.vocabulary.items).toEqual([])
    })
})
