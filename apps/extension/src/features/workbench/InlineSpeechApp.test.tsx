import { projectWorkbenchSettings, type Handoff, type WorkbenchRequest, type WorkbenchSession, type WorkbenchSnapshot } from '@limid/contracts'
import { act, startTransition, StrictMode, Suspense, use } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/sidepanel/App'
import { SpeechError } from '../../platform/web-speech/web-speech-synthesizer'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { inlineDictionary, inlineExamples } from '../../test-utils/inline-speech'
import { deferred, recordingSpeech } from '../../test-utils/speech'
import { fromWorkbenchSnapshot } from './snapshot'
import type { useWorkbenchSession } from './use-workbench-session'
import type * as WorkbenchSessionModule from './use-workbench-session'

const access = vi.hoisted(() => ({ session: undefined as ReturnType<typeof useWorkbenchSession> | undefined }))
vi.mock('./use-workbench-session', async (original) => {
    const module = await original<typeof WorkbenchSessionModule>()
    return { ...module, useWorkbenchSession: (options: Parameters<typeof useWorkbenchSession>[0]) => { const session = module.useWorkbenchSession(options); access.session = session; return session } }
})
const initial: WorkbenchSnapshot = { text: 'I run every morning.', sourceLanguage: 'fr', targetLanguage: 'ja', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', result: inlineDictionary(), outputRenderingFormat: 'inherit', status: 'completed', resultTruncated: false }
type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
let root: Root, element: HTMLDivElement, props: AppProps, data: WorkbenchSession, settings: ReturnType<typeof projectWorkbenchSettings>, recording: ReturnType<typeof recordingSpeech>
let listeners: Set<StorageListener>, requests: WorkbenchRequest[], handlers: TranslationStreamHandlers[], consumption: ReturnType<typeof deferred<unknown>> | undefined, suspended: ReturnType<typeof deferred<undefined>> | undefined
const collectWord = vi.fn<AppProps['vocabulary']['collect']>(), reviewWord = vi.fn<AppProps['vocabulary']['review']>(), favorite = vi.fn<AppProps['history']['setFavorite']>()
const translationStart = vi.fn<AppProps['translation']['start']>((_input, callbacks) => { handlers.push(callbacks); return { requestId: String(handlers.length), cancel: vi.fn() } })
const clipboard = vi.fn(async (_text: string) => undefined)
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
function client() {
    return createWorkbenchClient(async request => {
        requests.push(request)
        if (request.type === 'workbench.settings.get') return { version: 1, type: 'workbench.settings', payload: settings }
        if (request.type === 'workbench.handoff.consume' && consumption) return consumption.promise
        if (request.type === 'workbench.session.save') data.draft = structuredClone(request.payload)
        return { version: 1, type: 'workbench.session', payload: structuredClone(data) }
    })
}
function Delivery() { if (suspended) use(suspended.promise); return null }
const tree = (strict = false) => { const content = <Suspense fallback="Pending"><App {...props} /><Delivery /></Suspense>; return strict ? <StrictMode>{content}</StrictMode> : content }
const render = async (strict = false) => { await act(async () => root.render(tree(strict))) }
const inline = (index = 0) => element.querySelectorAll<HTMLButtonElement>('.inline-speech')[index]!
const button = (name: string) => { const value = [...element.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name); if (!value) throw new Error('Missing actual App button ' + name); return value }
const click = async (name: string) => { await act(async () => button(name).click()) }
function entry(node: HTMLElement) { const key = Object.keys(node).find(key => key.startsWith('__reactProps$'))!; return (Reflect.get(node, key) as { onClick: (event: { stopPropagation(): void }) => void }).onClick }
const event = { stopPropagation: () => undefined }
const notify = async (pending?: Handoff) => { await act(async () => { for (const listener of listeners) listener(pending ? { 'workbench.window.1': { newValue: { schemaVersion: 2, pending } } } : { settings: { newValue: TEST_SETTINGS } }, pending ? 'session' : 'local') }) }
beforeEach(async () => {
    vi.useFakeTimers(); vi.clearAllMocks(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    requests = []; handlers = []; listeners = new Set(); consumption = undefined; suspended = undefined
    data = { schemaVersion: 2, draft: structuredClone(initial) }; recording = recordingSpeech()
    settings = { ...projectWorkbenchSettings(TEST_SETTINGS), rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }
    vi.stubGlobal('chrome', { windows: { getCurrent: async () => ({ id: 1 }) }, storage: { onChanged: { addListener: (listener: StorageListener) => listeners.add(listener), removeListener: (listener: StorageListener) => listeners.delete(listener) } } })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
    props = {
        workbench: client(),
        translation: { start: translationStart, dispose: vi.fn() },
        runtime: { getSettingsProjection: vi.fn(), getSitePolicy: async () => failOpenSitePolicy(), openOptions: vi.fn(), startRegionCapture: vi.fn(), setCardPosition: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: async () => ({ count: 0, favoriteCount: 0 }), count: async () => 0, setFavorite: favorite, remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        vocabulary: { lookup: vi.fn(async () => undefined), collect: collectWord, sample: async () => [], generationWords: async () => [], review: reviewWord, forget: vi.fn(), list: async () => ({ items: [], truncated: false }), count: async () => 0, clear: vi.fn(), subscribe: () => () => undefined },
        speech: recording.synthesizer, uiLanguage: 'en',
    }
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    await render()
})
afterEach(async () => {
    await act(async () => root.unmount()); element.remove(); vi.unstubAllGlobals(); vi.useRealTimers()
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard); else Reflect.deleteProperty(navigator, 'clipboard')
})

describe('actual Panel inline reading and synchronous task ownership', () => {
    it('reads only word/original sentences, stops within the same tick, and keeps raw Copy and data unchanged', async () => {
        await act(async () => vi.advanceTimersByTime(500))
        const saves = requests.filter(request => request.type === 'workbench.session.save').length
        const first = entry(inline())
        await act(async () => { first(event); first(event); entry(inline(1))(event) })
        expect(recording.requests.map(item => item.request.text)).toEqual(['run', 'I run (with friends).'])
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(recording.requests[1]!.request.language).toBe('fr')
        expect(button('Listen').getAttribute('aria-pressed')).toBe('false')
        await click('Copy')
        expect(clipboard).toHaveBeenCalledExactlyOnceWith(initial.result)
        await act(async () => vi.advanceTimersByTime(1_000))
        expect(requests.filter(request => request.type === 'workbench.session.save')).toHaveLength(saves)
        expect(data.draft?.result).toBe(initial.result)
        expect(translationStart).not.toHaveBeenCalled()
        expect(collectWord).not.toHaveBeenCalled(); expect(reviewWord).not.toHaveBeenCalled(); expect(favorite).not.toHaveBeenCalled()
    })

    it.each(['word', 'context', 'examples'] as const)('uses the retained %s result input after the real session reconciles to another form language', async (profile) => {
        const raw = profile === 'examples' ? inlineExamples : inlineDictionary({ context: profile === 'context' })
        await act(async () => access.session!.open(fromWorkbenchSnapshot({ ...initial, result: raw })))
        await act(async () => access.session!.reconcile({ ...access.session!.getForm(), sourceLanguage: 'de', targetLanguage: 'en' }))
        expect(element.querySelector<HTMLSelectElement>('#source-language')?.value ?? access.session!.getForm().sourceLanguage).toBe('de')
        await act(async () => inline().click())
        expect(recording.requests[0]!.request).toMatchObject({ text: profile === 'examples' ? 'Bonjour (mon ami).' : 'run', language: profile === 'examples' ? 'ja' : 'fr' })
        expect(translationStart).not.toHaveBeenCalled()
    })

    const changes: [string, (session: ReturnType<typeof useWorkbenchSession>) => unknown][] = [
        ['edit', session => session.edit({ text: 'A changed input.' })], ['clear', session => session.clear()], ['start / Retry', session => session.start()],
        ['lookup', session => session.lookup({ start: 2, end: 5 })],
        ['generation', session => session.generate({ ...session.getForm(), text: 'run\nwalk', actionId: 'make-sentences', sourceLanguage: 'en', targetLanguage: 'en' })],
        ['open / restore', session => session.open(fromWorkbenchSnapshot(initial))], ['window initialize', session => session.initialize(1, fromWorkbenchSnapshot(initial))],
        ['reconcile', session => session.reconcile({ ...session.getForm(), sourceLanguage: 'en' })],
    ]
    it.each(changes)('retires on real session %s before an obsolete click or terminal can run', async (_name, change) => {
        const old = entry(inline())
        await act(async () => inline().click())
        await act(async () => { change(access.session!); old(event) })
        expect(recording.requests).toHaveLength(1)
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        await act(async () => recording.requests[0]!.pending.reject(new Error('Bearer sk-obsolete')))
        expect(element.textContent).not.toContain('sk-obsolete')
        expect(element.querySelector('.inline-speech[aria-pressed="true"]')).toBeNull()
    })

    it('retires on Back / Forward and contextual exit even if restored text and anchor IDs are identical', async () => {
        await act(async () => access.session!.open(fromWorkbenchSnapshot({ ...initial, text: 'Different parent.' })))
        await act(async () => inline().click())
        await click('Back'); await click('Forward')
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(recording.requests).toHaveLength(1)
        await act(async () => access.session!.reconcile({ ...access.session!.getForm(), contextualLookup: { start: 0, end: 9 } }))
        await act(async () => inline().click())
        await act(async () => access.session!.exitLookup())
        expect(recording.requests[1]!.signal.aborted).toBe(true)
    })

    it('keeps a later original/result reading alive when view cleanup retires the previous inline operation', async () => {
        await act(async () => inline().click())
        await click('Listen to original')
        await click('History'); await click('Translate workspace')
        expect(recording.requests.map(item => item.request.text)).toEqual(['run', initial.text])
        expect(recording.requests[1]!.signal.aborted).toBe(false)
        await act(async () => recording.requests[0]!.pending.reject(new SpeechError('network')))
        await click('Listen')
        expect(recording.requests[1]!.signal.aborted).toBe(true)
        expect(recording.requests[2]!.request.text).toContain('意味\n\n[verb] Move quickly.')
        expect(recording.requests[2]!.request.text).not.toMatch(/Word:|Meanings:|Translation:|\[English\]/)
        expect(recording.requests[2]!.request.language).toBe('ja')
    })

    it.each([['zh-Hans', '语境释义'], ['en', 'Meaning in context'], ['zh-Hant', '語境釋義'], ['ja', '文脈での意味'], ['fr', 'Sens en contexte']])('restores %s content/reading from a result while an unrun form and UI use other languages', async (targetLanguage, heading) => {
        const raw = inlineDictionary({ context: true })
        await act(async () => access.session!.open(fromWorkbenchSnapshot({ ...initial, result: raw, targetLanguage: 'auto',
            language: { sourceLanguage: 'fr', targetLanguage, sourceKind: 'explicit' } })))
        await act(async () => access.session!.reconcile({ ...access.session!.getForm(), sourceLanguage: 'ar', targetLanguage: 'de' }))
        settings = { ...settings, speech: { rate: 1.5, voices: [{ language: targetLanguage, voiceURI: 'retained-target' }] },
            appearance: { ...settings.appearance, language: 'zh-CN' } }
        await notify()
        expect(element.querySelector('.dictionary-definition h3')?.textContent).toBe(heading)
        await click('朗读')
        expect(recording.requests[0]!.request).toMatchObject({ language: targetLanguage, rate: 1.5, voiceURI: 'retained-target' })
        expect(recording.requests[0]!.request.text).toContain(heading + '\n\nMove quickly.')
        expect(recording.requests[0]!.request.text).not.toMatch(/Word:|Translation:|\[English\]|rʌn/)
        await act(async () => inline(1).click())
        expect(recording.requests[1]!.request).toMatchObject({ text: 'I run (with friends).', language: 'fr' })
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        await click('复制'); expect(clipboard).toHaveBeenCalledExactlyOnceWith(raw)
        expect(translationStart).not.toHaveBeenCalled(); expect(collectWord).not.toHaveBeenCalled(); expect(reviewWord).not.toHaveBeenCalled()
    })

    it('invalidates the old workspace button across a view round trip and pagehide without a new task', async () => {
        const old = entry(inline())
        await click('History'); await click('Translate workspace')
        await act(async () => old(event))
        expect(recording.requests).toHaveLength(0)
        await act(async () => inline().click())
        const latest = entry(inline())
        await act(async () => { window.dispatchEvent(new Event('pagehide')); latest(event) })
        expect(recording.requests).toHaveLength(1)
        expect(recording.requests[0]!.signal.aborted).toBe(true)
    })

    it('retires before the actual consume await and requires an explicit new click if consumption fails', async () => {
        const pending: Handoff = { id: 'inline-handoff', createdAt: 1, snapshot: { ...initial, text: 'New task.' } }
        consumption = deferred<unknown>()
        const old = entry(inline())
        await act(async () => inline().click())
        await notify(pending)
        await act(async () => { old(event) })
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(recording.requests).toHaveLength(1)
        await act(async () => consumption!.reject(new Error('current consume failure')))
        await act(async () => inline().click())
        expect(recording.requests).toHaveLength(2)
    })

    it.each(['workbench', 'translation', 'speech'] as const)('rejects old buttons on actual %s replacement before suspended layout cleanup', async (changed) => {
        const old = entry(inline())
        const first = recording
        if (changed === 'workbench') props.workbench = client()
        if (changed === 'translation') props.translation = { ...props.translation }
        if (changed === 'speech') { recording = recordingSpeech(); props.speech = recording.synthesizer }
        suspended = deferred<undefined>()
        await act(async () => startTransition(() => root.render(tree())))
        await act(async () => old(event))
        expect(first.requests).toHaveLength(0); expect(recording.requests).toHaveLength(0)
        const gate = suspended; suspended = undefined
        await act(async () => gate.resolve(undefined))
    })

    it('uses latest voice settings for the next click while visual settings preserve the current operation', async () => {
        await act(async () => inline().click())
        settings = { ...settings, speech: { rate: 2, voices: [{ language: 'fr', voiceURI: 'latest-French' }] }, appearance: { ...settings.appearance, theme: 'dark', language: 'zh-CN', fontSize: 'large', density: 'compact' } }
        await notify()
        expect(recording.requests).toHaveLength(1)
        expect(recording.requests[0]!.signal.aborted).toBe(false)
        await act(async () => inline(1).click())
        expect(recording.requests[1]!.request).toMatchObject({ language: 'fr', rate: 2, voiceURI: 'latest-French' })
    })

    it('separates safe inline failure status from Copy, and activates with zero TTS under StrictMode', async () => {
        await render(true)
        expect(recording.requests).toHaveLength(0)
        await act(async () => inline().click())
        await act(async () => recording.requests[0]!.pending.reject(new Error('secret voiceURI sk-private')))
        expect(element.textContent).toContain('Could not read this text aloud.')
        expect(element.textContent).not.toContain('sk-private')
        await click('Copy')
        expect(element.textContent).toContain('Copied')
        expect(element.textContent).toContain('Could not read this text aloud.')
    })
})
