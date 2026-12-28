import { lexMarkdown } from '../markdown/lex-markdown'
import type { RuntimeRequestV1, SettingsProjectionV1, TranslationStartMessageV1 } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { createQuickVocabularyClient } from '../../platform/chrome/runtime/quick-vocabulary-client'
import { createRuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import { subscribeVocabularyChanges } from '../../platform/chrome/runtime/settings-notifications'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { ControlledSettingsPort } from '../../test-utils/settings-port'
import { QuickTranslationRoot, type QuickTranslationRootProps } from './QuickTranslationRoot'

/** Actual Root, runtime client, Quick vocabulary client and both real subscribe functions; only Chrome events/streams are fake. */
const projection: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'p', defaultModelId: 'm',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'en' },
    speech: { rate: 1.5, voices: [{ language: 'en', voiceURI: 'preferred' }] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}
let root: Root
let element: HTMLDivElement
let props: QuickTranslationRootProps
let ports: ControlledSettingsPort[]
let inputs: TranslationStartMessageV1['payload'][]
let handlers: TranslationStreamHandlers[]
let reply: unknown
let transportFailure: boolean
const sent = vi.fn<(request: RuntimeRequestV1) => void>()
const lookup = vi.fn<(term: string) => void>()
const speak = vi.fn<NonNullable<QuickTranslationRootProps['speech']>['speak']>()

beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    ports = []
    inputs = []
    handlers = []
    reply = { version: 1, type: 'settings.projection', payload: projection }
    transportFailure = false
    vi.stubGlobal('chrome', { runtime: { connect: () => { const port = new ControlledSettingsPort(); ports.push(port); return port.asPort() } } })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    speak.mockResolvedValue(undefined)
    props = {
        selection: { text: 'Serendipity', capturedAt: 1, rect: { left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 } },
        runtime: createRuntimeRequestClient((request) => {
            sent(request)
            if (transportFailure) return Promise.reject(new Error('transport failed'))
            return Promise.resolve(request.type === 'settings.projection.get' ? reply : { version: 1, type: 'ok' })
        }),
        translation: { start: (input, callbacks) => { inputs.push(input); handlers.push(callbacks); return { requestId: String(inputs.length), cancel: vi.fn() } }, dispose: vi.fn() },
        vocabulary: createQuickVocabularyClient(async (request) => {
            if (request.type === 'vocabulary.lookup') { lookup(request.payload.term); return { version: 1, type: 'vocabulary.lookup', payload: {} } }
            throw new Error('Unexpected vocabulary write')
        }, { subscribe: subscribeVocabularyChanges }),
        workbench: createWorkbenchClient(async () => ({ version: 1, type: 'ok' })),
        speech: { available: true, voices: async () => [], speak, cancel: vi.fn() }, onClose: vi.fn(),
    }
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove(); vi.unstubAllGlobals() })

async function render(): Promise<void> {
    await act(async () => { root.render(<LocaleProvider locale="en"><QuickTranslationRoot key={props.selection.text} {...props} /></LocaleProvider>) })
}
async function emit(raw: unknown): Promise<void> {
    await act(async () => { for (const port of ports.filter((item) => item.messages.size > 0)) port.emit(raw) })
}
async function completed(): Promise<void> {
    await act(async () => { handlers.at(-1)!.onCompleted({ text: '**Usable** result.' }) })
}
function button(name: string): HTMLButtonElement {
    const found = Array.from(element.querySelectorAll('button')).find(node => node.textContent === name || node.getAttribute('aria-label') === name || name === 'Retry' && node.textContent === 'Translate again')
    if (!found) throw new Error(`Missing button: ${name}`)
    return found
}

describe('Quick settings message boundary', () => {
    for (const layout of ['standard', 'compact'] as const) {
        it.each([{}, null, { ...projection, speech: undefined }, { ...projection, rendering: { markdown: 'yes' } }, { ...projection, pageAction: null }])(`${layout} rejects bad one-shot settings before any translation and recovers on explicit Retry`, async (payload) => {
            props.layout = layout
            reply = { version: 1, type: 'settings.projection', payload }
            await render()
            expect(inputs).toEqual([])
            expect(element.querySelector('[data-code="CONFIG_INVALID"]')?.textContent).toContain('Could not read extension settings')
            expect(element.textContent).not.toContain('synthetic-extra')
            await act(async () => { button('Open settings').click() })
            expect(sent.mock.calls.filter(([request]) => request.type === 'options.open')).toHaveLength(1)
            expect(inputs).toEqual([])
            reply = { version: 1, type: 'settings.projection', payload: projection }
            await act(async () => { button('Retry').click() })
            expect(inputs).toEqual([{ text: 'Serendipity', sourceLanguage: 'en', targetLanguage: 'en', actionId: 'translate', providerId: 'p', modelId: 'm', forceRefresh: true }])
            await completed()
            expect(element.querySelector('[role="alert"]')).toBeNull()
            expect(element.querySelector('.ai-card__text')?.textContent).toContain('Usable')
        })

        it(`${layout} keeps completed rendering, speech and vocabulary state when Port payloads are invalid`, async () => {
            props.layout = layout
            await render()
            await emit({ version: 1, type: 'settings.projection', payload: projection })
            await completed()
            expect(element.querySelector('.ai-card__text strong')?.textContent).toBe('Usable')
            const initialLookups = lookup.mock.calls.length
            const original = element.innerHTML
            for (const payload of [null, {}, { ...projection, speech: { rate: 9, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }, { ...projection, speech: { rate: 1, voices: [{ language: 'en', voiceURI: '' }] } }, { ...projection, defaultProviderId: null }]) await emit({ version: 1, type: 'settings.projection', payload })
            expect(element.innerHTML).toBe(original)
            expect(lookup).toHaveBeenCalledTimes(initialLookups)
            expect(inputs).toHaveLength(1)
            expect(speak).not.toHaveBeenCalled()
            if (layout === 'compact') { props.layout = 'standard'; await render() }
            await act(async () => { button('Listen').click() })
            expect(speak).toHaveBeenLastCalledWith({ text: '**Usable** result.', language: 'en', rate: 1.5, voiceURI: 'preferred' }, expect.any(AbortSignal))
            await emit({ version: 1, type: 'settings.projection', payload: { ...projection, revision: 1, speech: { rate: 2, voices: [{ language: 'en', voiceURI: 'new-preference' }] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } } })
            expect(element.querySelector('.ai-card__text strong')).toBeNull()
            expect(element.querySelector('.ai-card__text')?.textContent).toBe('**Usable** result.')
            expect(element.textContent).toContain('Settings updated.')
            await act(async () => { button('Listen').click() })
            expect(speak).toHaveBeenLastCalledWith({ text: '**Usable** result.', language: 'en', rate: 2, voiceURI: 'new-preference' }, expect.any(AbortSignal))
            await emit({ version: 1, type: 'vocabulary.changed', payload: 'extra-only' })
            expect(lookup).toHaveBeenCalledTimes(initialLookups + 1)
            expect(inputs).toHaveLength(1)
        })

        it(`${layout} rejects old subscription callbacks after the content key changes and after unmount`, async () => {
            props.layout = layout
            await render()
            await completed()
            const previous = ports.flatMap((port) => port.addedMessages)
            props.selection = { ...props.selection, text: 'Coincidence' }
            await render()
            await completed()
            await emit({ version: 1, type: 'settings.projection', payload: projection })
            const markup = element.innerHTML
            const calls = lookup.mock.calls.length
            await act(async () => { for (const callback of previous) { callback({ version: 1, type: 'settings.projection', payload: { ...projection, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } } }); callback({ version: 1, type: 'vocabulary.changed' }) } })
            expect(element.innerHTML).toBe(markup)
            expect(lookup).toHaveBeenCalledTimes(calls)
            expect(inputs).toHaveLength(2)
            const active = ports.flatMap((port) => port.addedMessages)
            await act(async () => { root.unmount() })
            for (const callback of active) callback({ version: 1, type: 'settings.projection', payload: null })
            expect(element.innerHTML).toBe('')
            expect(lookup).toHaveBeenCalledTimes(calls)
            expect(ports.every((port) => port.messages.size === 0 && port.disconnects.size === 0)).toBe(true)
            root = createRoot(element)
        })
    }

    it('distinguishes a complete unconfigured projection from a real transport failure', async () => {
        reply = { version: 1, type: 'settings.projection', payload: { ...projection, hasDefaultProvider: false } }
        await render()
        expect(inputs).toEqual([])
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('No translation provider')
        transportFailure = true
        await act(async () => { button('Retry').click() })
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('Could not read extension settings')
        expect(inputs).toEqual([])
        transportFailure = false
        reply = { version: 1, type: 'settings.projection', payload: projection }
        await act(async () => { button('Retry').click() })
        expect(inputs).toHaveLength(1)
    })
})
