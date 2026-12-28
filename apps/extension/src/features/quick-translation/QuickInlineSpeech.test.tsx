import { lexMarkdown } from '../markdown/lex-markdown'
import type { RuntimeRequestV1, SettingsProjectionV1, TranslationStartMessageV1, WorkbenchRequest } from '@limid/contracts'
import { act, startTransition, StrictMode, Suspense, use } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { createQuickVocabularyClient } from '../../platform/chrome/runtime/quick-vocabulary-client'
import { createRuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { SpeechError } from '../../platform/web-speech/web-speech-synthesizer'
import { inlineDictionary, inlineExamples } from '../../test-utils/inline-speech'
import { ControlledSettingsPort } from '../../test-utils/settings-port'
import { deferred, recordingSpeech } from '../../test-utils/speech'
import type { SelectionWritebackResult } from '../selection/selection-writeback'
import { QuickCardShell } from './QuickCardShell'
import { QuickTranslationRoot, type QuickTranslationRootProps } from './QuickTranslationRoot'

const settings: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'p1', defaultModelId: 'model',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'fr', targetLanguage: 'ja' },
    speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}
const envelope = (payload = settings) => ({ version: 1, type: 'settings.projection', payload })
let root: Root, element: HTMLDivElement, props: QuickTranslationRootProps, recording: ReturnType<typeof recordingSpeech>
let ports: ControlledSettingsPort[], reads: ReturnType<typeof deferred<unknown>>[], handlers: TranslationStreamHandlers[], inputs: TranslationStartMessageV1['payload'][]
let requests: RuntimeRequestV1[], handoffs: WorkbenchRequest[], handoff: ReturnType<typeof deferred<unknown>>, replacement: ReturnType<typeof deferred<SelectionWritebackResult>>
let suspended: ReturnType<typeof deferred<undefined>> | undefined, strict: boolean, pinned: boolean, locale: 'en' | 'zh-CN'
const writes = vi.fn(), clipboard = vi.fn(async (_text: string) => undefined), mover = { start: vi.fn(), move: vi.fn(), end: vi.fn(), nudge: vi.fn() }
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
function runtime() {
    return createRuntimeRequestClient(async request => {
        requests.push(request)
        if (request.type !== 'settings.projection.get') return { version: 1, type: 'ok' }
        const read = deferred<unknown>(); reads.push(read); return read.promise
    })
}
function Delivery() { if (suspended) use(suspended.promise); return null }
function tree() {
    const content = <Suspense fallback="Pending"><LocaleProvider locale={locale}><QuickCardShell layout={props.layout ?? 'standard'} pinned={pinned} onClose={props.onClose}
        onTogglePin={() => { pinned = !pinned; root.render(tree()) }} onExpand={() => { props.layout = 'standard'; root.render(tree()) }} mover={mover}>
        <QuickTranslationRoot {...props} /></QuickCardShell><Delivery /></LocaleProvider></Suspense>
    return strict ? <StrictMode>{content}</StrictMode> : content
}
const render = async () => { await act(async () => root.render(tree())) }
const resolve = async (index = reads.length - 1, value = settings) => { await act(async () => reads[index]!.resolve(envelope(value))) }
const complete = async (text = inlineDictionary(), truncated = false) => { await act(async () => handlers.at(-1)!.onCompleted({ text, ...(truncated ? { truncated: true } : {}) })) }
const ready = async (text = inlineDictionary()) => { await render(); await resolve(); await complete(text) }
const inline = (index = 0) => element.querySelectorAll<HTMLButtonElement>('.inline-speech')[index]!
function button(name: string) {
    const found = [...element.querySelectorAll('button')].find(node => node.textContent?.trim() === name || node.getAttribute('aria-label') === name || name === 'Retry' && node.getAttribute('aria-label') === 'Translate again')
    if (!found) throw new Error('Missing actual Quick button ' + name)
    return found
}
const click = async (name: string) => { await act(async () => button(name).click()) }
function entry(node: HTMLElement) {
    const key = Object.keys(node).find(key => key.startsWith('__reactProps$'))!
    return (Reflect.get(node, key) as { onClick: (event: { stopPropagation(): void }) => void }).onClick
}
const event = { stopPropagation: () => undefined }
const emit = async (value = settings) => { await act(async () => { for (const port of ports) port.emit(envelope(value)) }) }
beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); vi.clearAllMocks()
    ports = []; reads = []; handlers = []; inputs = []; requests = []; handoffs = []
    handoff = deferred<unknown>(); replacement = deferred<SelectionWritebackResult>(); suspended = undefined; strict = false; pinned = false; locale = 'en'
    recording = recordingSpeech()
    vi.stubGlobal('chrome', { runtime: { connect: () => { const port = new ControlledSettingsPort(); ports.push(port); return port.asPort() } } })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
    props = {
        selection: { text: 'run', capturedAt: 1, rect: { left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 } }, runtime: runtime(),
        translation: { start: (payload, callbacks) => { inputs.push(payload); handlers.push(callbacks); return { requestId: String(inputs.length), cancel: vi.fn() } }, dispose: vi.fn() },
        vocabulary: createQuickVocabularyClient(async request => {
            if (request.type === 'vocabulary.lookup') return { version: 1, type: 'vocabulary.lookup', payload: {} }
            writes(request); throw new Error('Unexpected vocabulary write')
        }, { subscribe: () => () => undefined }),
        workbench: createWorkbenchClient(async request => { handoffs.push(request); await handoff.promise; return { version: 1, type: 'ok' } }),
        speech: recording.synthesizer, onClose: vi.fn(), onLayout: vi.fn(),
    }
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => {
    await act(async () => root.unmount()); element.remove(); vi.unstubAllGlobals()
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard); else Reflect.deleteProperty(navigator, 'clipboard')
})

describe('actual Quick inline reading, card layout and task ownership', () => {
    it.each(['standard', 'compact'] as const)('%s reads exact originals, has same-tick Stop and safe failure without changing data or requests', async layout => {
        props.layout = layout; await ready()
        const before = requests.length, first = entry(inline())
        expect(recording.requests).toHaveLength(0)
        await act(async () => { first(event); first(event); entry(inline(1))(event) })
        expect(recording.requests.map(item => item.request.text)).toEqual(['run', 'I run (with friends).'])
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(recording.requests[1]!.request.language).toBe('fr')
        expect(inline(1).getAttribute('aria-pressed')).toBe('true')
        await act(async () => recording.requests[1]!.pending.reject(new Error('secret voiceURI sk-private')))
        expect(element.textContent).toContain('Could not read this text aloud.'); expect(element.textContent).not.toContain('sk-private')
        expect(requests).toHaveLength(before); expect(inputs).toHaveLength(1); expect(writes).not.toHaveBeenCalled(); expect(handoffs).toHaveLength(0)
        if (layout === 'compact') await click('Show the full card')
        await click('Copy'); expect(clipboard).toHaveBeenCalledExactlyOnceWith(inlineDictionary())
        expect(recording.requests).toHaveLength(2)
    })

    it.each(['word', 'context', 'examples'] as const)('uses the retained %s input language despite later global settings', async profile => {
        await ready(profile === 'examples' ? inlineExamples : inlineDictionary({ context: profile === 'context' }))
        await emit({ ...settings, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'de', targetLanguage: 'en' }, speech: { rate: 2, voices: [{ language: profile === 'examples' ? 'ja' : 'fr', voiceURI: 'latest' }] } })
        await act(async () => inline().click())
        expect(recording.requests[0]!.request).toMatchObject({ text: profile === 'examples' ? 'Bonjour (mon ami).' : 'run', language: profile === 'examples' ? 'ja' : 'fr', rate: 2, voiceURI: 'latest' })
        expect(inputs).toHaveLength(1)
    })

    it('retires before Retry awaits settings, and rejects the previous button after the identical result completes', async () => {
        await ready(); const old = entry(inline())
        await act(async () => inline().click())
        await act(async () => { button('Retry').click(); old(event) })
        expect(reads).toHaveLength(2); expect(inputs).toHaveLength(1)
        expect(recording.requests).toHaveLength(1); expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(inline().disabled).toBe(true)
        await resolve(); await complete()
        await act(async () => { old(event); inline().click() })
        expect(recording.requests).toHaveLength(2)
        await act(async () => recording.requests[0]!.pending.reject(new SpeechError('network')))
        expect(recording.requests[1]!.signal.aborted).toBe(false); expect(inline().getAttribute('aria-pressed')).toBe('true')
    })

    it('keeps old anchors inactive when Retry fails, then recovers only through a new explicit request', async () => {
        await ready(); const old = entry(inline())
        await act(async () => inline().click()); await click('Retry')
        await act(async () => reads.at(-1)!.reject(new Error('settings failure')))
        await act(async () => old(event))
        expect(element.querySelector('.inline-speech')).toBeNull(); expect(recording.requests).toHaveLength(1)
        await click('Retry'); await resolve(); await complete()
        expect(recording.requests).toHaveLength(1)
        await act(async () => inline().click()); expect(recording.requests).toHaveLength(2)
    })

    it.each(['transfer', 'replace'] as const)('retires before %s awaits and restores explicit reading after failure', async operation => {
        if (operation === 'replace') props.writeback = { available: () => true, subscribe: () => () => undefined, replace: vi.fn(() => replacement.promise), revoke: vi.fn() }
        await ready(); const old = entry(inline())
        await act(async () => inline().click())
        await act(async () => { button(operation === 'transfer' ? 'Open in side panel' : 'Write at cursor').click(); old(event) })
        expect(recording.requests).toHaveLength(1); expect(recording.requests[0]!.signal.aborted).toBe(true); expect(inline().disabled).toBe(true)
        if (operation === 'transfer') {
            expect(handoffs[0]).toMatchObject({ type: 'workbench.handoff', payload: { result: inlineDictionary(), sourceLanguage: 'fr', targetLanguage: 'ja' } })
            await act(async () => handoff.reject(new Error('current handoff failure')))
        } else {
            expect(props.writeback?.replace).toHaveBeenCalledExactlyOnceWith(inlineDictionary())
            await act(async () => replacement.resolve({ ok: false, reason: 'rejected' }))
        }
        expect(props.onClose).not.toHaveBeenCalled()
        await act(async () => { old(event); inline().click() }); expect(recording.requests).toHaveLength(2)
    })

    it.each(['transfer', 'replace'] as const)('late old %s success cannot close the new selection or stop its reader', async operation => {
        if (operation === 'replace') props.writeback = { available: () => true, subscribe: () => () => undefined, replace: () => replacement.promise, revoke: vi.fn() }
        await ready(); await act(async () => inline().click())
        await click(operation === 'transfer' ? 'Open in side panel' : 'Write at cursor')
        props.selection = { ...props.selection, capturedAt: 2 }
        await render(); await resolve(); await complete(); await act(async () => inline().click())
        if (operation === 'transfer') await act(async () => handoff.resolve(undefined))
        else await act(async () => replacement.resolve({ ok: true }))
        expect(props.onClose).not.toHaveBeenCalled(); expect(recording.requests).toHaveLength(2)
        expect(recording.requests[1]!.signal.aborted).toBe(false); expect(inline().disabled).toBe(false)
    })

    it('abandons an old pending Retry when the same text is selected again', async () => {
        await ready(); const old = entry(inline())
        await click('Retry'); const abandoned = reads.at(-1)!
        props.selection = { ...props.selection, capturedAt: 2 }; await render(); await resolve(); await complete()
        await act(async () => inline().click())
        await act(async () => { abandoned.reject(new Error('obsolete read')); old(event) })
        expect(inputs).toHaveLength(2); expect(recording.requests).toHaveLength(1); expect(recording.requests[0]!.signal.aborted).toBe(false)
        expect(element.textContent).not.toContain('obsolete read')
    })

    it.each(['runtime', 'translation', 'speech', 'selection'] as const)('rejects old buttons on %s replacement before suspended layout cleanup', async changed => {
        await ready(); const old = entry(inline()), first = recording
        if (changed === 'runtime') props.runtime = runtime()
        if (changed === 'translation') props.translation = { ...props.translation }
        if (changed === 'speech') { recording = recordingSpeech(); props.speech = recording.synthesizer }
        if (changed === 'selection') props.selection = { ...props.selection, capturedAt: 2 }
        suspended = deferred<undefined>(); await act(async () => startTransition(() => root.render(tree())))
        await act(async () => old(event))
        expect(first.requests).toHaveLength(0); expect(recording.requests).toHaveLength(0)
        const gate = suspended; suspended = undefined; await act(async () => gate.resolve(undefined))
    })

    it('keeps the current reading through pin, locale, layout and renderer changes, then uses the latest voice', async () => {
        await ready(); await act(async () => inline().click()); await click('Pin card')
        props.layout = 'compact'; locale = 'zh-CN'; await render()
        await emit({ ...settings, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, speech: { rate: 2, voices: [{ language: 'fr', voiceURI: 'latest' }] } })
        expect(recording.requests).toHaveLength(1); expect(recording.requests[0]!.signal.aborted).toBe(false)
        expect(element.querySelector('.ai-card')?.getAttribute('data-layout')).toBe('compact')
        expect(element.querySelector('.dictionary-result')).not.toBeNull()
        await act(async () => inline(1).click()); expect(recording.requests[1]!.request).toMatchObject({ rate: 2, voiceURI: 'latest' })
        expect(inputs).toHaveLength(1); expect(writes).not.toHaveBeenCalled()
    })

    it('shares a reader with source/result controls and ignores obsolete failures', async () => {
        await ready(); await act(async () => inline().click()); await click('Listen to original'); await click('Listen')
        expect(recording.requests.slice(0, 2).map(item => item.request.text)).toEqual(['run', 'run'])
        expect(recording.requests[2]!.request).toMatchObject({ language: 'ja' })
        expect(recording.requests[2]!.request.text).toContain('意味\n\n[verb] Move quickly.')
        expect(recording.requests[2]!.request.text).not.toMatch(/Word:|Meanings:|Translation:|\[English\]/)
        await act(async () => recording.requests[0]!.pending.reject(new SpeechError('not-allowed')))
        expect(recording.requests[2]!.signal.aborted).toBe(false)
        await act(async () => inline(1).click())
        expect(recording.requests[2]!.signal.aborted).toBe(true); expect(recording.requests[3]!.request.text).toBe('I run (with friends).')
    })

    it.each([
        ['en', 'zh-Hans', '语境释义'], ['zh-CN', 'en', 'Meaning in context'], ['en', 'zh-Hant', '語境釋義'],
        ['zh-CN', 'ja', '文脈での意味'], ['en', 'fr', 'Sens en contexte'],
    ] as const)('uses resolved %s/%s content and voice despite later UI/default changes', async (interfaceLocale, targetLanguage, heading) => {
        locale = interfaceLocale
        const raw = inlineDictionary({ context: true })
        await render(); await resolve()
        await act(async () => handlers.at(-1)!.onResolved!({
            language: { sourceLanguage: 'fr', targetLanguage, sourceKind: 'explicit' }, dictionary: true,
            providerId: 'p1', modelId: 'model', actionId: 'translate', outputRenderingFormat: 'text',
            effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [],
        }))
        await complete(raw)
        await emit({ ...settings, translation: { ...settings.translation, targetLanguage: 'de', sourceLanguage: 'ar' }, speech: { rate: 1.5, voices: [{ language: targetLanguage, voiceURI: 'latest-target' }] } })
        locale = interfaceLocale === 'en' ? 'zh-CN' : 'en'; await render()
        expect(element.querySelector('.dictionary-definition h3')?.textContent).toBe(heading)
        await click(locale === 'en' ? 'Listen' : '朗读')
        expect(recording.requests[0]!.request).toMatchObject({ language: targetLanguage, rate: 1.5, voiceURI: 'latest-target' })
        expect(recording.requests[0]!.request.text).toContain(heading + '\n\nMove quickly.')
        expect(recording.requests[0]!.request.text).not.toMatch(/Word:|Translation:|\[English\]|rʌn/)
        await act(async () => inline().click())
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(recording.requests[1]!.request).toMatchObject({ text: 'run', language: 'fr' })
        await click(locale === 'en' ? 'Copy' : '复制')
        expect(clipboard).toHaveBeenCalledExactlyOnceWith(raw)
        expect(inputs).toHaveLength(1); expect(writes).not.toHaveBeenCalled(); expect(handoffs).toHaveLength(0)
    })

    it('retires on pagehide and actual shell close, without moving focus or starting a drag from an inline pointer', async () => {
        props.onClose = vi.fn(() => root.render(null)); await ready()
        const handle = element.querySelector<HTMLElement>('.ai-card__handle')!; handle.focus()
        await act(async () => { inline().dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); inline().click() })
        expect(document.activeElement).toBe(handle); expect(mover.start).not.toHaveBeenCalled()
        const old = entry(inline()); await act(async () => { window.dispatchEvent(new Event('pagehide')); old(event) })
        expect(recording.requests).toHaveLength(1); expect(recording.requests[0]!.signal.aborted).toBe(true)
        await act(async () => inline().click()); await click('Close')
        expect(recording.requests[1]!.signal.aborted).toBe(true); expect(element.querySelector('.ai-card')).toBeNull()
    })

    it('starts with zero TTS in StrictMode and provides no anchors for truncation or malformed output', async () => {
        strict = true; await render(); await resolve(); await complete(inlineDictionary(), true)
        expect(recording.requests).toHaveLength(0); expect(element.querySelector('.inline-speech')).toBeNull()
        await click('Retry'); await resolve(); await complete('Word: run\n\n/rʌn/')
        expect(element.querySelector('.inline-speech')).toBeNull(); expect(element.querySelector('.ai-card__text')?.textContent).toBe('Word: run\n\n/rʌn/')
    })
})
