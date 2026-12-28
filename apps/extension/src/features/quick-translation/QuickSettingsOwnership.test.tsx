import { lexMarkdown } from '../markdown/lex-markdown'
import { runtimeResponseV1Schema, settingsProjectionV1Schema, type RuntimeRequestV1, type SettingsProjectionV1, type TranslationStartMessageV1, type WorkbenchRequest } from '@limid/contracts'
import { act, startTransition, StrictMode, Suspense, use, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { quickMessages } from '../../i18n/messages/quick'
import { createQuickVocabularyClient } from '../../platform/chrome/runtime/quick-vocabulary-client'
import { createRuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import { subscribeVocabularyChanges } from '../../platform/chrome/runtime/settings-notifications'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { ControlledSettingsPort } from '../../test-utils/settings-port'
import { QuickCardShell } from './QuickCardShell'
import { QuickTranslationRoot, type QuickTranslationRootProps } from './QuickTranslationRoot'

const page: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'page-provider', defaultModelId: 'page-model',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'zh-Hans' },
    pageAction: { id: 'page-action', name: 'Page action' },
    speech: { rate: 1, voices: [{ language: 'zh-Hans', voiceURI: 'old-voice' }] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}
const notification: SettingsProjectionV1 = {
    version: 1, revision: 1, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'global-provider', defaultModelId: 'global-model',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'ja', targetLanguage: 'de' },
    speech: { rate: 2, voices: [{ language: 'zh-Hans', voiceURI: 'new-voice' }] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}
const text = '**Current** result.'
const input = { text: 'Serendipity', sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'page-action', providerId: 'page-provider', modelId: 'page-model' }

function envelope(payload: SettingsProjectionV1) {
    const raw = { version: 1, type: 'settings.projection', payload }
    expect(settingsProjectionV1Schema.safeParse(payload).success).toBe(true)
    expect(runtimeResponseV1Schema.safeParse(raw).success).toBe(true)
    return raw
}
function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

let root: Root | undefined
let element: HTMLDivElement
let props: QuickTranslationRootProps
let ports: ControlledSettingsPort[]
let reads: ReturnType<typeof deferred<unknown>>[]
let inputs: TranslationStartMessageV1['payload'][]
let handlers: TranslationStreamHandlers[]
let contentKey: number
let locale: 'en' | 'zh-CN'
let strict: boolean
let shell: boolean
let layoutDelivery: (() => void) | undefined
let suspended: Promise<undefined> | undefined
let suspendedRenders: number
const requests = vi.fn<(request: RuntimeRequestV1) => void>()
const lookup = vi.fn<(term: string) => void>()
const speak = vi.fn<QuickTranslationRootProps['speech']['speak']>()
const handoff = vi.fn<(request: WorkbenchRequest) => void>()
const writes = vi.fn<(payload: unknown) => void>()

function runtime() {
    return createRuntimeRequestClient((request) => {
        requests(request)
        if (request.type !== 'settings.projection.get') return Promise.resolve({ version: 1, type: 'ok' })
        const read = deferred<unknown>()
        reads.push(read)
        return read.promise
    })
}
beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    ports = []; reads = []; inputs = []; handlers = []
    contentKey = 0; locale = 'en'; strict = false; shell = false; layoutDelivery = undefined; suspended = undefined; suspendedRenders = 0
    speak.mockResolvedValue(undefined)
    vi.stubGlobal('chrome', { runtime: { connect: () => { const port = new ControlledSettingsPort(); ports.push(port); return port.asPort() } } })
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    props = {
        selection: { text: 'Serendipity', capturedAt: 1, rect: { left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 } },
        runtime: runtime(),
        translation: { start: (payload, callbacks) => { const input = { ...payload }; delete input.forceRefresh; inputs.push(input); handlers.push(callbacks); return { requestId: String(inputs.length), cancel: vi.fn() } }, dispose: vi.fn() },
        vocabulary: createQuickVocabularyClient(async (request) => {
            if (request.type === 'vocabulary.lookup') { lookup(request.payload.term); return { version: 1, type: 'vocabulary.lookup', payload: {} } }
            if (request.type === 'vocabulary.collect') {
                writes(request.payload)
                return { version: 1, type: 'vocabulary.item', payload: { created: true, item: { version: 1, id: 'saved', ...request.payload, createdAt: 1, updatedAt: 1, reviewCount: 0 } } }
            }
            throw new Error('Unexpected vocabulary write')
        }, { subscribe: subscribeVocabularyChanges }),
        workbench: createWorkbenchClient(async (request) => { handoff(request); return { version: 1, type: 'ok' } }),
        speech: { available: true, voices: async () => [], speak, cancel: vi.fn() }, onClose: vi.fn(),
    }
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; element.remove(); vi.unstubAllGlobals(); vi.useRealTimers() })

function Delivery() {
    useLayoutEffect(() => { layoutDelivery?.() })
    if (suspended) { suspendedRenders += 1; use(suspended) }
    return null
}
function view() {
    const content = <QuickTranslationRoot key={contentKey} {...props} />
    const card = shell ? <QuickCardShell layout={props.layout ?? 'standard'} pinned={false} onClose={props.onClose} onTogglePin={() => undefined} onExpand={() => { props.layout = 'standard'; root!.render(view()) }} mover={{ start: () => undefined, move: () => undefined, end: () => undefined, nudge: () => undefined }}>{content}</QuickCardShell> : content
    const tree = <Suspense fallback="Waiting for the test render"><LocaleProvider locale={locale}>{card}<Delivery /></LocaleProvider></Suspense>
    return strict ? <StrictMode>{tree}</StrictMode> : tree
}
async function render(): Promise<void> { await act(async () => { root!.render(view()) }) }
async function resolve(index: number, payload = page): Promise<void> { await act(async () => { reads[index]!.resolve(envelope(payload)) }) }
async function emitRaw(raw: unknown): Promise<void> { await act(async () => { for (const port of ports) port.emit(raw) }) }
async function emit(payload = notification): Promise<void> { await emitRaw(envelope(payload)) }
async function complete(): Promise<void> { await act(async () => { handlers.at(-1)!.onCompleted({ text }) }) }
function button(name: string): HTMLButtonElement {
    const found = [...element.querySelectorAll('button')].find(node => node.textContent === name || node.getAttribute('aria-label') === name || name === 'Retry' && node.getAttribute('aria-label') === 'Translate again')
    if (!found) throw new Error(`Missing actual button: ${name}`)
    return found
}
async function retry(): Promise<void> {
    const preparing = element.querySelector<HTMLButtonElement>('.ai-card__stop')
    if (preparing) await act(async () => preparing.click())
    await act(async () => button('Retry').click())
}
async function listen(): Promise<void> {
    if (props.layout === 'compact') { props.layout = 'standard'; await render() }
    await act(async () => { button('Listen').click() })
}
function expectPlain(): void { expect(element.querySelector('.ai-card__text strong')).toBeNull(); expect(element.querySelector('.ai-card__text')?.textContent).toBe(text) }
function expectMarkdown(): void { expect(element.querySelector('.ai-card__text strong')?.textContent).toBe('Current') }
async function reject(index: number): Promise<void> { await act(async () => { reads[index]!.reject(new Error('Controlled read failure')) }) }
async function action(value: string): Promise<void> {
    await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__picker')!.click())
    await act(async () => element.querySelector<HTMLButtonElement>(`.ai-card__menu [data-value="${value}"]`)!.click())
}

describe('Quick settings adoption ownership', () => {
    for (const layout of ['standard', 'compact'] as const) {
        it(`${layout} keeps the first Port display when an older page get finishes, and still sends the page request once`, async () => {
            props.layout = layout
            await render(); expect(reads).toHaveLength(1)
            await emit(); expect(inputs).toEqual([])
            await resolve(0); await complete()
            expect(inputs).toEqual([input])
            expectPlain()
            expect(element.textContent).not.toContain('Settings updated.')
            await listen()
            expect(speak).toHaveBeenLastCalledWith({ text, language: 'zh-Hans', rate: 2, voiceURI: 'new-voice' }, expect.any(AbortSignal))
        })

        it(`${layout} keeps a later Port display and update hint through an in-flight Retry`, async () => {
            props.layout = layout
            await render(); await resolve(0); await complete(); await emit(page)
            if (layout === 'compact') await emit(page)
            await retry(); expect(reads).toHaveLength(2)
            expect(element.textContent).not.toContain('Settings updated.')
            await emit(); expectPlain(); expect(inputs).toHaveLength(1)
            await resolve(1); await complete()
            expectPlain(); expect(element.textContent).toContain('Settings updated.')
            expect(inputs).toEqual([input, input])
            await listen()
            expect(speak).toHaveBeenLastCalledWith({ text, language: 'zh-Hans', rate: 2, voiceURI: 'new-voice' }, expect.any(AbortSignal))
        })

        for (const failure of ['transport', 'invalid', 'unconfigured'] as const) {
            it(`${layout} never turns a ${failure} current get into a request using a legal Port`, async () => {
                props.layout = layout
                await render(); await emit()
                if (failure === 'transport') await reject(0)
                else if (failure === 'invalid') await act(async () => { reads[0]!.resolve({ version: 1, type: 'settings.projection', payload: {} }) })
                else await resolve(0, { ...page, hasDefaultProvider: false })
                expect(inputs).toEqual([]); expect(reads).toHaveLength(1)
                expect(element.querySelector('[role="alert"]')?.textContent).toContain(failure === 'unconfigured' ? 'No translation provider' : 'Could not read extension settings')
                await emit(); expect(inputs).toEqual([])
                await retry(); await resolve(1); await complete()
                expect(inputs).toEqual([input]); expectMarkdown()
            })
        }
    }

    it('allows a later get to update display when the last Port preceded its dispatch', async () => {
        await render(); await resolve(0); await complete(); await emit()
        const next = { ...page, defaultProviderId: 'next-provider', defaultModelId: 'next-model', pageAction: { id: 'next-action', name: 'Next action' }, speech: { rate: 0.5, voices: [] } }
        await retry(); await resolve(1, next); await complete()
        expectMarkdown(); expect(element.textContent).not.toContain('Settings updated.')
        expect(inputs.at(-1)).toEqual({ ...input, providerId: 'next-provider', modelId: 'next-model' })
        await listen(); expect(speak.mock.calls.at(-1)?.[0]).toEqual({ text, language: 'zh-Hans', rate: 0.5, voiceURI: undefined })
    })

    it('adopts identical Port messages without a hint and still shows a later real version change', async () => {
        await render(); await emit(); await emit(notification); await resolve(0); await complete()
        expectPlain(); expect(element.textContent).not.toContain('Settings updated.')
        await retry()
        await act(async () => { for (const port of ports) port.emit(envelope(notification)); reads[1]!.resolve(envelope(page)) })
        await complete(); expectPlain(); expect(element.textContent).not.toContain('Settings updated.')
        await emit({ ...notification, revision: 2, speech: { rate: 0.5, voices: [] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } })
        expectMarkdown(); expect(element.textContent).toContain('Settings updated.')
        await listen(); expect(speak.mock.calls.at(-1)?.[0].rate).toBe(0.5)
        expect(inputs).toEqual([input, input]); expect(reads).toHaveLength(2)
    })

    it('accepts a get followed by Port and preserves legal missing IDs, false and empty voices', async () => {
        const minimal: SettingsProjectionV1 = { version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, translation: page.translation, speech: { rate: 0.5, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }
        await render(); await resolve(0, minimal); await complete()
        expect(inputs).toEqual([{ text: 'Serendipity', sourceLanguage: page.translation.sourceLanguage, targetLanguage: page.translation.targetLanguage, actionId: 'translate' }]); expectPlain()
        await emit({ ...notification, hasDefaultProvider: false, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } })
        expectMarkdown(); expect(element.textContent).not.toContain('Settings updated.')
        expect(inputs).toHaveLength(1); expect(reads).toHaveLength(1)
    })

    for (const newer of ['success', 'failure'] as const) for (const older of ['success', 'failure'] as const) {
        it(`ignores old get ${older} after the latest get ${newer}, including its finally`, async () => {
            await render(); await retry()
            if (newer === 'success') { await resolve(1); await complete() } else await reject(1)
            const before = element.innerHTML
            if (older === 'success') await resolve(0, notification); else await reject(0)
            expect(element.innerHTML).toBe(before)
            expect(inputs).toEqual(newer === 'success' ? [input] : [])
            expect(reads).toHaveLength(2)
        })
    }

    it.each(['success', 'failure'] as const)('keeps the current preparing controls disabled when an old get ends with %s', async (older) => {
        props.writeback = { available: () => true, subscribe: () => () => undefined, replace: vi.fn<NonNullable<QuickTranslationRootProps['writeback']>['replace']>(async () => ({ ok: true })), revoke: vi.fn() }
        await render(); await retry()
        expect(element.querySelector('.ai-card__stop')).not.toBeNull()
        if (older === 'success') await resolve(0); else await reject(0)
        expect(element.querySelector('.ai-card__stop')).not.toBeNull(); expect(inputs).toEqual([])
        await resolve(1); await complete(); expect(element.querySelector<HTMLButtonElement>('.ai-card__picker')?.disabled).toBe(false)
    })

    it('only the third of three interleaved attempts may request or set page Action', async () => {
        props.writeback = { available: () => true, subscribe: () => () => undefined, replace: vi.fn<NonNullable<QuickTranslationRootProps['writeback']>['replace']>(async () => ({ ok: true })), revoke: vi.fn() }
        await render(); await retry(); await retry(); await emit(); await resolve(1); await reject(0)
        expect(inputs).toEqual([]); expect(element.querySelector('.ai-card__stop')).not.toBeNull()
        await resolve(2); await complete(); expectPlain(); expect(inputs).toEqual([input])
        expect(element.querySelector<HTMLButtonElement>('.ai-card__picker')?.dataset.value).toBe('page-action')
    })

    it('does not count malformed or retired Port messages as the first display or supersede a get', async () => {
        vi.useFakeTimers()
        await render()
        const previous = ports.flatMap((port) => port.addedMessages)
        await emitRaw({ version: 1, type: 'settings.projection', payload: null })
        await act(async () => { for (const port of ports) port.emitDisconnect(); await vi.advanceTimersByTimeAsync(1000) })
        expect(ports).toHaveLength(4)
        await act(async () => { for (const callback of previous) callback(envelope(notification)) })
        await resolve(0); await complete(); expectMarkdown()
        await emit(); expectPlain(); expect(element.textContent).not.toContain('Settings updated.')
        await emit({ ...notification, revision: 2 }); expect(element.textContent).toContain('Settings updated.')
        expect(reads).toHaveLength(1); expect(inputs).toHaveLength(1)
    })

    it('keeps first-Port state and the display subscription across Action changes; explicit actions still win', async () => {
        props.writeback = { available: () => true, subscribe: () => () => undefined, replace: vi.fn<NonNullable<QuickTranslationRootProps['writeback']>['replace']>(async () => ({ ok: true })), revoke: vi.fn() }
        await render(); await emit(); await resolve(0); await complete()
        const previous = ports.filter((port) => port.messages.size > 0)
        await action('polish'); expect(reads).toHaveLength(2)
        expect(previous.every((port) => port.messages.size > 0)).toBe(true)
        await emit({ ...notification, revision: 2 }); await resolve(1); await complete()
        const retained = previous.filter((port) => port.messages.size > 0)
        expect(retained).toHaveLength(1)
        const display = retained[0]!
        expectPlain(); expect(element.textContent).toContain('Settings updated.')
        expect(inputs.at(-1)).toEqual({ ...input, actionId: 'polish' })
        await action('translate'); await resolve(2); await complete()
        expect(inputs.at(-1)?.actionId).toBe('translate'); expect(display.messages.size).toBe(1)
        await action('page-action'); await emit(); await resolve(3); await complete()
        expect(inputs.at(-1)).toEqual(input); expectPlain(); expect(display.messages.size).toBe(1); expect(display.disconnect).not.toHaveBeenCalled()
    })

    it('expands the real shell and changes locale, frame callbacks and geometry without new reads or subscriptions', async () => {
        shell = true; props.layout = 'compact'
        await render(); await emit(); await resolve(0); await complete(); await emit({ ...notification, revision: 2 })
        const connects = ports.length
        await act(async () => { [...element.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === quickMessages.en['card.expand'])!.click() })
        expect(props.layout).toBe('standard'); expectPlain()
        props = { ...props, onLayout: vi.fn(), onClose: vi.fn(), selection: { ...props.selection, rect: { ...props.selection.rect, left: 30 } } }
        locale = 'zh-CN'; await render()
        expectPlain(); expect(element.textContent).toContain('设置已更新')
        expect(reads).toHaveLength(1); expect(inputs).toHaveLength(1); expect(ports).toHaveLength(connects)
        await emit(page); expectMarkdown(); expect(reads).toHaveLength(1)
    })

    for (const changed of ['runtime', 'translation', 'text', 'key'] as const) {
        it(`${changed} replacement owns a new first Port, get and lifecycle, and ignores old callbacks`, async () => {
            await render()
            const previous = ports.flatMap((port) => port.addedMessages)
            if (changed === 'runtime') props.runtime = runtime()
            else if (changed === 'translation') props.translation = { ...props.translation }
            else if (changed === 'text') props.selection = { ...props.selection, text: 'Coincidence' }
            else contentKey += 1
            await render(); expect(reads).toHaveLength(2)
            await act(async () => { for (const callback of previous) callback(envelope(page)) })
            await emit(); await resolve(1); await complete(); expectPlain()
            expect(element.textContent).not.toContain('Settings updated.')
            const before = element.innerHTML
            await resolve(0); expect(element.innerHTML).toBe(before)
            expect(inputs).toEqual([{ ...input, text: props.selection.text }])
        })
    }

    it.each(['success', 'failure'] as const)('StrictMode never revives the discarded get %s or its first Port', async (older) => {
        strict = true
        await render(); expect(reads).toHaveLength(2)
        await emit(); await resolve(1); await complete()
        if (older === 'success') await resolve(0); else await reject(0)
        expectPlain(); expect(inputs).toEqual([input]); expect(element.textContent).not.toContain('Settings updated.')
        await emit({ ...notification, revision: 2 }); expect(element.textContent).toContain('Settings updated.')
    })

    it('rejects a still-registered old listener in the new layout before passive cleanup', async () => {
        await render(); await resolve(0); await complete(); await emit(page)
        const previous = ports.filter((port) => port.messages.size > 0)
        let delivered = false
        props.runtime = runtime()
        layoutDelivery = () => {
            layoutDelivery = undefined
            expect(previous.every((port) => port.messages.size > 0)).toBe(true)
            for (const port of previous) port.emit(envelope(notification))
            delivered = true
        }
        await render(); expect(delivered).toBe(true)
        // Old Port would turn the still-completed result into plain text before the new get can finish.
        expectMarkdown(); expect(element.textContent).not.toContain('Settings updated.')
        await emit(); await resolve(1); await complete(); expectPlain(); expect(inputs).toHaveLength(2)
    })

    it.each(['success', 'failure'] as const)('rejects an old get %s after the replacement rendered while its commit and cleanup are suspended', async (older) => {
        await render()
        const previous = ports.filter((port) => port.messages.size > 0)
        const gate = deferred<undefined>()
        props.runtime = runtime(); suspended = gate.promise
        await act(async () => { startTransition(() => { root!.render(view()) }) })
        expect(suspendedRenders).toBeGreaterThan(0)
        expect(previous.every((port) => port.messages.size > 0)).toBe(true)
        if (older === 'success') await resolve(0); else await reject(0)
        expect(inputs).toEqual([]); expect(element.querySelector('[role="alert"]')).toBeNull()
        await act(async () => { for (const port of previous) port.emit(envelope(notification)) })
        suspended = undefined
        await act(async () => { gate.resolve(undefined) })
        await emit(page); await resolve(1); await complete(); expectMarkdown()
        expect(element.textContent).not.toContain('Settings updated.'); expect(inputs).toEqual([input])
    })

    it('updates only the next Listen while preserving current speech, result, collect and handoff language sources', async () => {
        shell = true
        const speaking = deferred<undefined>()
        speak.mockReturnValueOnce(speaking.promise)
        await render(); await resolve(0)
        await act(async () => { handlers[0]!.onResolved?.({ language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, outputRenderingFormat: 'inherit' as const, providerId: 'resolved-provider', modelId: 'resolved-model', actionId: 'resolved-action', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] }); handlers[0]!.onCompleted({ text, historyWarning: 'history-capacity', truncated: true }) })
        await listen(); const signal = speak.mock.calls[0]![1]
        await emit(); await emit()
        expectPlain(); expect(signal.aborted).toBe(false); expect(speak).toHaveBeenCalledTimes(1)
        expect(element.querySelector('.history-save-warning')).not.toBeNull()
        await act(async () => { button('Stop reading').click() })
        expect(signal.aborted).toBe(true)
        await listen(); expect(speak.mock.calls.at(-1)?.[0]).toEqual({ text, language: 'zh-Hans', rate: 2, voiceURI: 'new-voice' })
        await act(async () => { button('Save word').click() })
        expect(writes).toHaveBeenLastCalledWith({ term: 'Serendipity', description: text, sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        await act(async () => { button('Open in side panel').click() })
        expect(handoff.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'resolved-provider', modelId: 'resolved-model', actionId: 'resolved-action', result: text, resultTruncated: true } })
        expect(reads).toHaveLength(1); expect(inputs).toEqual([input])
    })

    it.each(['success', 'failure'] as const)('unmount prevents a pending get %s and queued listeners from reviving content', async (older) => {
        await render(); const previous = ports.flatMap((port) => port.addedMessages)
        await act(async () => { root!.unmount() }); root = undefined
        if (older === 'success') await resolve(0); else await reject(0)
        for (const callback of previous) callback(envelope(notification))
        expect(element.innerHTML).toBe(''); expect(inputs).toEqual([])
        expect(ports.every((port) => port.messages.size === 0 && port.disconnects.size === 0)).toBe(true)
    })
})
