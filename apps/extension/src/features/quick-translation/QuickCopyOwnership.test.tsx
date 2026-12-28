import { act, startTransition, StrictMode, Suspense, use, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runtimeResponseV1Schema, settingsProjectionV1Schema, type SettingsProjectionV1, type TranslationStartMessageV1 } from '@limid/contracts'
import { LocaleProvider } from '../../i18n/react'
import { createRuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import { createQuickVocabularyClient } from '../../platform/chrome/runtime/quick-vocabulary-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { subscribeVocabularyChanges } from '../../platform/chrome/runtime/settings-notifications'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { ControlledSettingsPort } from '../../test-utils/settings-port'
import { QuickCardShell } from './QuickCardShell'
import { QuickTranslationRoot, type QuickTranslationRootProps } from './QuickTranslationRoot'

const projection: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'copy-provider', defaultModelId: 'copy-model',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'zh-Hans' },
    speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}
const firstText = '**First** result.\n第二行\u0000尾'
const secondText = '**Second** result.'
const unavailable = 'Copy was unavailable. Select the text to copy it manually.'
type Locale = 'en' | 'zh-CN'
function envelope(payload: SettingsProjectionV1 = projection) {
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
let copies: { text: string; pending: ReturnType<typeof deferred<undefined>> }[]
let contentKey: number
let locale: Locale
let strict: boolean
let shell: boolean
let pinned: boolean
let layoutDelivery: (() => void) | undefined
let suspended: Promise<undefined> | undefined
let suspendedRenders: number
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const write = vi.fn<(text: string) => Promise<void>>()
const speak = vi.fn<QuickTranslationRootProps['speech']['speak']>(async () => undefined)
const vocabularyRequest = vi.fn(async () => ({ version: 1, type: 'vocabulary.lookup', payload: {} }))
const workbenchRequest = vi.fn(async () => ({ version: 1, type: 'ok' }))
function runtime() {
    return createRuntimeRequestClient((request) => {
        if (request.type !== 'settings.projection.get') return Promise.resolve({ version: 1, type: 'ok' })
        const pending = deferred<unknown>()
        reads.push(pending)
        return pending.promise
    })
}
function translation() {
    return {
        start: (payload: TranslationStartMessageV1['payload'], callbacks: TranslationStreamHandlers) => {
            inputs.push(payload)
            handlers.push(callbacks)
            return { requestId: String(inputs.length), cancel: vi.fn() }
        },
        dispose: vi.fn(),
    }
}
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    ports = []; reads = []; inputs = []; handlers = []; copies = []; contentKey = 0; locale = 'en'
    strict = false; shell = false; pinned = false; layoutDelivery = undefined; suspended = undefined; suspendedRenders = 0
    write.mockImplementation((text) => {
        const pending = deferred<undefined>()
        copies.push({ text, pending })
        return pending.promise
    })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
    vi.stubGlobal('chrome', { runtime: { connect: () => { const port = new ControlledSettingsPort(); ports.push(port); return port.asPort() } } })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    props = {
        selection: { text: 'Original sentence.', capturedAt: 1, rect: { left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 } },
        runtime: runtime(), translation: translation(),
        vocabulary: createQuickVocabularyClient(vocabularyRequest, { subscribe: subscribeVocabularyChanges }),
        workbench: createWorkbenchClient(workbenchRequest),
        speech: { available: false, voices: async () => [], speak, cancel: vi.fn() },
        onClose: vi.fn(), onLayout: vi.fn(),
    }
})
afterEach(async () => {
    await act(async () => { root?.unmount(); for (const copy of copies) copy.pending.resolve(undefined) })
    root = undefined
    element.remove()
    vi.unstubAllGlobals()
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
})
function Delivery() {
    useLayoutEffect(() => { layoutDelivery?.() })
    if (suspended) { suspendedRenders += 1; use(suspended) }
    return null
}
function content() {
    const body = <QuickTranslationRoot {...props} key={contentKey} />
    const card = shell ? <QuickCardShell layout={props.layout ?? 'standard'} pinned={pinned}
        onClose={props.onClose} onTogglePin={() => { pinned = !pinned; root!.render(content()) }}
        onExpand={() => { props.layout = 'standard'; root!.render(content()) }}
        mover={{ start: () => undefined, move: () => undefined, end: () => undefined, nudge: () => undefined }}>{body}</QuickCardShell> : body
    const tree = <Suspense fallback="Waiting for the test render"><LocaleProvider locale={locale}>{card}<Delivery /></LocaleProvider></Suspense>
    return strict ? <StrictMode>{tree}</StrictMode> : tree
}
async function render() { await act(async () => { root!.render(content()) }) }
async function resolveRead(index: number) { await act(async () => { reads[index]!.resolve(envelope()) }) }
async function complete(text = firstText) { await act(async () => { handlers.at(-1)!.onCompleted({ text }) }) }
async function ready(text = firstText) { await render(); await resolveRead(0); await complete(text) }
function button(name: string): HTMLButtonElement {
    const value = [...element.querySelectorAll('button')].find(item => item.textContent === name || item.getAttribute('aria-label') === name || name === 'Retry' && item.getAttribute('aria-label') === 'Translate again')
    if (!value) throw new Error('Missing actual button: ' + name)
    return value
}
function copied(): boolean { return [...element.querySelectorAll('button')].some((node) => node.getAttribute('aria-label') === 'Copied' || node.getAttribute('aria-label') === '已复制') }
async function clickCopy() { await act(async () => { button(copied() ? 'Copied' : 'Copy').click() }) }
async function retry() { await act(async () => { button('Retry').click() }) }
async function success(index: number) { await act(async () => { copies[index]!.pending.resolve(undefined) }) }
async function failure(index: number) { await act(async () => { copies[index]!.pending.reject(new Error('Controlled private clipboard failure')) }) }
function expectNoCopyFeedback() {
    expect(copied()).toBe(false)
    expect(element.textContent).not.toContain(unavailable)
}
function expectUnavailable() {
    expect(copied()).toBe(false)
    expect([...element.querySelectorAll('[role="status"]')].filter((item) => item.textContent === unavailable)).toHaveLength(1)
    expect(button('Copy').disabled).toBe(false)
}
async function fragment(text = firstText) {
    await render(); await resolveRead(0)
    await act(async () => { handlers[0]!.onDelta(text) })
}
async function settle(index: number, outcome: 'success' | 'failure') {
    if (outcome === 'success') await success(index)
    else await failure(index)
}
async function emitDisplay(revision = projection.revision) {
    await act(async () => { for (const port of ports) port.emit(envelope({ ...projection, revision, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, speech: { rate: 2, voices: [] } })) })
}

describe('Quick copy ownership: nine baseline regressions', () => {
    it('D1 ignores an old copy success after Retry produces a different result', async () => {
        await ready(); await clickCopy(); await retry(); await resolveRead(1); await complete(secondText)
        await success(0)
        expectNoCopyFeedback()
        expect(copies[0]!.text).toBe(firstText)
        expect(inputs).toHaveLength(2)
    })
    it('D2 ignores an old copy success after the explicit Action changes', async () => {
        props.writeback = { available: () => true, subscribe: () => () => undefined, replace: async () => ({ ok: true }), revoke: vi.fn() }
        await ready(); await clickCopy()
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__picker')!.click())
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__menu [data-value="polish"]')!.click())
        await resolveRead(1); await complete(secondText); await success(0)
        expectNoCopyFeedback()
        expect(inputs.at(-1)?.actionId).toBe('polish')
    })
    it('D3 keeps the latest success when an older copy fails on the same text', async () => {
        await ready(); await clickCopy(); await clickCopy(); await success(1); await failure(0)
        expect(copied()).toBe(true)
        expect(element.textContent).not.toContain(unavailable)
        expect(copies).toHaveLength(2)
    })
    it('D4 keeps the latest failure when an older copy succeeds', async () => {
        await ready(); await clickCopy(); await clickCopy(); await failure(1); await success(0)
        expectUnavailable()
        expect(copies).toHaveLength(2)
    })
    it('D5 invalidates the old copy synchronously while Retry is still reading settings', async () => {
        await ready(); await clickCopy(); await retry()
        expect(element.querySelector('.ai-card__text')?.textContent).toBe(firstText)
        await success(0)
        expectNoCopyFeedback()
        expect(reads).toHaveLength(2)
        expect(inputs).toHaveLength(1)
    })
    it('D6 ignores an old copy even when the new request returns identical text', async () => {
        await ready(); await clickCopy(); await retry(); await resolveRead(1); await complete(firstText); await success(0)
        expectNoCopyFeedback()
        expect(inputs).toHaveLength(2)
    })
    it('D7 retires Copied when a streaming fragment receives another delta', async () => {
        await render(); await resolveRead(0)
        await act(async () => { handlers[0]!.onDelta('partial') }); await clickCopy(); await success(0)
        expect(copied()).toBe(true)
        await act(async () => { handlers[0]!.onDelta(' later') })
        expectNoCopyFeedback()
        expect(copies[0]!.text).toBe('partial')
    })
    it('D8 captures a new delta through the actual old button handler in the same React tick', async () => {
        await render(); await resolveRead(0)
        await act(async () => { handlers[0]!.onDelta('partial') })
        const copyButton = button('Copy')
        await act(async () => { handlers[0]!.onDelta(' later'); copyButton.click() })
        expect(copies[0]!.text).toBe('partial later')
        expect(element.querySelector('.ai-card__text')?.textContent).toBe('partial later')
        await success(0)
        expect(copied()).toBe(true)
    })
    it('D9 ignores an old copy after replacing the actual runtime source', async () => {
        await ready(); await clickCopy(); props.runtime = runtime(); await render(); await resolveRead(1); await complete(secondText)
        await success(0)
        expectNoCopyFeedback()
        expect(inputs).toHaveLength(2)
    })
})

describe('Quick copy snapshots, failure and recovery', () => {
    it('keeps result feedback when an earlier original copy fails late', async () => {
        await ready()
        await act(async () => { button('Copy original').click() })
        expect(copies[0]!.text).toBe('Original sentence.')
        await clickCopy()
        await success(1)
        await failure(0)
        expect(copied()).toBe(true)
        expect(button('Copy original').disabled).toBe(false)
        expect(element.textContent).not.toContain(unavailable)
    })
    it.each([
        ['whitespace', ' \t\n\r '],
        ['Markdown source', '# Title\n\n**Bold** and `code`.\n'],
        ['Unicode and controls', '中文🙂e\u0301\u0000\u0001\t\r\n尾'],
        ['full long result', '长🙂\n'.repeat(110_000) + 'END'],
    ])('passes the entire nonempty %s to the API before awaiting its terminal', async (_name, text) => {
        await ready(text)
        const originalInputs = structuredClone(inputs)
        const lookupCalls = vocabularyRequest.mock.calls.length
        await act(async () => {
            button('Copy').click()
            expect(write).toHaveBeenCalledExactlyOnceWith(text)
            expect(copied()).toBe(false)
        })
        await success(0)
        expect(copied()).toBe(true)
        expect(inputs).toEqual(originalInputs)
        expect(reads).toHaveLength(1)
        expect(workbenchRequest).not.toHaveBeenCalled()
        expect(vocabularyRequest).toHaveBeenCalledTimes(lookupCalls)
        expect(speak).not.toHaveBeenCalled()
    })

    it('makes no call for empty text, including an empty synchronous state behind an enabled old button', async () => {
        await render(); await resolveRead(0)
        expect(element.querySelector('.ai-card__primary-actions [title="Copy"]')).toBeNull()
        await act(async () => { handlers[0]!.onDelta('visible') })
        const oldButton = button('Copy')
        await act(async () => { handlers[0]!.onCompleted({ text: '' }); oldButton.click() })
        expect(write).not.toHaveBeenCalled()
        expect(element.querySelector('.ai-card__primary-actions [title="Copy"]')).toBeNull()
        expectNoCopyFeedback()
    })

    it.each(['reject', 'throw', 'no-clipboard', 'no-writeText'] as const)('shows one safe status for %s and keeps the current focus and manual retry', async (kind) => {
        await ready()
        const onLayout = vi.mocked(props.onLayout!)
        const layoutCalls = onLayout.mock.calls.length
        const target = button('Copy'); target.focus()
        if (kind === 'throw') write.mockImplementationOnce(() => { throw new Error('Private error with text/key/url') })
        if (kind === 'no-clipboard') Reflect.deleteProperty(navigator, 'clipboard')
        if (kind === 'no-writeText') Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {} })
        await clickCopy()
        if (kind === 'reject') await failure(0)
        expectUnavailable()
        expect(document.activeElement).toBe(target)
        expect(onLayout.mock.calls.length).toBeGreaterThan(layoutCalls)
        expect(element.textContent).not.toContain('Private')
        expect(element.querySelector('.ai-card__text')?.textContent).toBe(firstText)
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
        await clickCopy()
        expectNoCopyFeedback()
        await success(copies.length - 1)
        expect(copied()).toBe(true)
        expect(element.textContent).not.toContain(unavailable)
        expect(reads).toHaveLength(1)
        expect(inputs).toHaveLength(1)
    })

    it('keeps translation errors separate from copy failure', async () => {
        await fragment()
        await act(async () => { handlers[0]!.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Safe translation error.', retryable: true }) })
        const error = element.querySelector('[role="alert"]')?.textContent
        await clickCopy(); await failure(0)
        expectUnavailable()
        expect(element.querySelector('[role="alert"]')?.textContent).toBe(error)
        await clickCopy(); await success(1)
        expect(copied()).toBe(true)
        expect(element.querySelector('[role="alert"]')?.textContent).toBe(error)
    })

    it('keeps history and truncation notices while clearing only its own feedback', async () => {
        await render(); await resolveRead(0)
        await act(async () => { handlers[0]!.onCompleted({ text: firstText, historyWarning: 'history-capacity', truncated: true }) })
        const history = element.querySelector('.history-save-warning')?.textContent
        const notices = [...element.querySelectorAll('[role="status"]')].map((node) => node.textContent)
        await clickCopy(); await failure(0)
        expectUnavailable()
        expect(element.querySelector('.history-save-warning')?.textContent).toBe(history)
        await clickCopy(); await success(1)
        expect([...element.querySelectorAll('[role="status"]')].map((node) => node.textContent)).toEqual(notices)
    })

    it.each(['success', 'failure'] as const)('ignores an older %s while the latest same-tick copy is still pending', async (older) => {
        await ready()
        const target = button('Copy')
        await act(async () => { target.click(); target.click() })
        expect(write).toHaveBeenCalledTimes(2)
        expect(copies.map((copy) => copy.text)).toEqual([firstText, firstText])
        await settle(0, older)
        expectNoCopyFeedback()
        await success(1)
        expect(copied()).toBe(true)
    })

    it.each(['success', 'failure'] as const)('keeps the latest failure after an older %s', async (older) => {
        await ready(); await clickCopy(); await clickCopy(); await failure(1); await settle(0, older)
        expectUnavailable()
    })
})

describe('Quick copy text and actual result identity', () => {
    it.each(['pending', 'copied', 'unavailable'] as const)('retires %s on a same-length different final text without showing stale feedback in layout', async (feedback) => {
        await fragment('ABCD'); await clickCopy()
        if (feedback === 'copied') await success(0)
        if (feedback === 'unavailable') await failure(0)
        const frames: string[] = []
        props.onLayout = () => { if (element.querySelector('.ai-card__text')?.textContent === 'WXYZ') frames.push((element.textContent ?? '') + (copied() ? 'Copied' : '')) }
        await render()
        await complete('WXYZ')
        if (feedback === 'pending') await success(0)
        expectNoCopyFeedback()
        expect(frames.length).toBeGreaterThan(0)
        expect(frames.every((frame) => !frame.includes('Copied') && !frame.includes(unavailable))).toBe(true)
    })

    it.each(['pending', 'copied', 'unavailable'] as const)('never revives %s through committed A to AB to A', async (feedback) => {
        await fragment('A'); await clickCopy()
        if (feedback === 'copied') await success(0)
        if (feedback === 'unavailable') await failure(0)
        await act(async () => { handlers[0]!.onDelta('B') })
        expectNoCopyFeedback()
        await complete('A')
        if (feedback === 'pending') await success(0)
        expectNoCopyFeedback()
    })

    it.each(['success', 'failure'] as const)('checks synchronous text before an old %s in the delta-to-render gap', async (outcome) => {
        await fragment('A'); await clickCopy()
        await act(async () => { handlers[0]!.onDelta('B'); copies[0]!.pending[outcome === 'success' ? 'resolve' : 'reject'](undefined) })
        expectNoCopyFeedback()
        expect(element.querySelector('.ai-card__text')?.textContent).toBe('AB')
    })

    it('does not retire a same-tick new-text copy when it fails', async () => {
        await fragment('A')
        const target = button('Copy')
        await act(async () => { handlers[0]!.onDelta('B'); target.click() })
        expect(copies[0]!.text).toBe('AB')
        await failure(0)
        expectUnavailable()
    })

    it.each(['completed', 'failed', 'cancelled', 'Stop', 'resolved', 'started'] as const)('preserves Copied for same-input, same-text %s metadata', async (terminal) => {
        await fragment(); await clickCopy(); await success(0)
        await act(async () => {
            const current = handlers[0]!
            if (terminal === 'completed') current.onCompleted({ text: firstText, usage: { inputTokens: 1, outputTokens: 2 }, historyWarning: 'history-failed' })
            if (terminal === 'failed') current.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Safe failure.', retryable: true })
            if (terminal === 'cancelled') current.onCancelled()
            if (terminal === 'Stop') button('Stop').click()
            if (terminal === 'resolved') current.onResolved?.({ language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, outputRenderingFormat: 'inherit' as const, providerId: 'copy-provider', modelId: 'copy-model', actionId: 'translate', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] })
            if (terminal === 'started') current.onStarted?.()
        })
        expect(copied()).toBe(true)
        expect(reads).toHaveLength(1)
        expect(inputs).toHaveLength(1)
    })

    it.each(['failed', 'cancelled'] as const)('allows a new copy of a nonempty %s fragment', async (terminal) => {
        await fragment()
        await act(async () => {
            if (terminal === 'failed') handlers[0]!.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Safe failure.', retryable: true })
            else handlers[0]!.onCancelled()
        })
        await clickCopy(); await success(0)
        expect(copied()).toBe(true)
        expect(write).toHaveBeenCalledExactlyOnceWith(firstText)
    })

    it.each(['pending', 'copied', 'unavailable'] as const)('retires a preparation-period %s when a new input completes identically in one React batch', async (feedback) => {
        await ready(); await retry(); await clickCopy()
        expect(copies[0]!.text).toBe(firstText)
        if (feedback === 'copied') { await success(0); expect(copied()).toBe(true) }
        if (feedback === 'unavailable') { await failure(0); expectUnavailable() }
        props.translation.start = (payload, callbacks) => {
            inputs.push(payload); handlers.push(callbacks)
            callbacks.onCompleted({ text: firstText })
            return { requestId: 'synchronous-current-input', cancel: vi.fn() }
        }
        await resolveRead(1)
        expect(element.querySelector('.ai-card__text')?.textContent).toBe(firstText)
        expectNoCopyFeedback()
        if (feedback === 'pending') { await success(0); expectNoCopyFeedback() }
        await clickCopy(); await success(1)
        expect(copied()).toBe(true)
        expect(inputs).toHaveLength(2)
    })

    it('clears a preparation-period copy failure before a later different stream result', async () => {
        await ready(); await retry(); await clickCopy(); await failure(0)
        expectUnavailable()
        await resolveRead(1); await complete(secondText)
        expectNoCopyFeedback()
    })
})

describe('Quick copy actual sources, lifecycle and display', () => {
    for (const changed of ['runtime', 'translation', 'selection'] as const) {
        it.each(['success', 'failure'] as const)(`rejects an old %s after replacing ${changed}, including identical results`, async (outcome) => {
            await ready(); await clickCopy()
            if (changed === 'runtime') props.runtime = runtime()
            if (changed === 'translation') props.translation = translation()
            if (changed === 'selection') props.selection = { ...props.selection, text: 'Other selection.' }
            await render(); await resolveRead(1); await complete(firstText)
            await clickCopy(); await success(1); await settle(0, outcome)
            expect(copied()).toBe(true)
            expect(element.textContent).not.toContain(unavailable)
        })
    }

    it.each(['success', 'failure'] as const)('keeps an old content-key %s out of a new card', async (outcome) => {
        await ready(); await clickCopy(); contentKey += 1
        await render(); await resolveRead(1); await complete(firstText); await settle(0, outcome)
        expectNoCopyFeedback()
        expect(inputs).toHaveLength(2)
    })

    it.each(['success', 'failure'] as const)('observes an already-issued %s after unmount without another write or request', async (outcome) => {
        await ready(); await clickCopy()
        await act(async () => { root!.unmount() }); root = undefined
        await settle(0, outcome)
        expect(element.textContent).toBe('')
        expect(write).toHaveBeenCalledTimes(1)
        expect(reads).toHaveLength(1)
        expect(inputs).toHaveLength(1)
        expect(props.onClose).not.toHaveBeenCalled()
    })

    it('uses independent StrictMode lifetimes and does not revive old copy or startup results', async () => {
        strict = true
        await render(); expect(reads).toHaveLength(2)
        await resolveRead(1); await complete(); await clickCopy()
        props.runtime = runtime()
        await render(); await resolveRead(2); await complete(firstText); await success(0); await resolveRead(0)
        expectNoCopyFeedback()
        expect(inputs).toHaveLength(2)
        await clickCopy(); await success(1)
        expect(copied()).toBe(true)
    })

    for (const changed of ['runtime', 'translation'] as const) {
        it.each(['success', 'failure'] as const)(`rejects obsolete DOM entry and copy %s during a suspended ${changed} replacement before cleanup`, async (outcome) => {
            await ready(); await clickCopy()
            const oldButton = button('Copy')
            const previousPorts = ports.filter((port) => port.messages.size > 0)
            const gate = deferred<undefined>()
            if (changed === 'runtime') props.runtime = runtime()
            else props.translation = translation()
            suspended = gate.promise
            await act(async () => { startTransition(() => { root!.render(content()) }) })
            expect(suspendedRenders).toBeGreaterThan(0)
            expect(previousPorts.every((port) => port.messages.size > 0)).toBe(true)
            await act(async () => { oldButton.click() })
            expect(write).toHaveBeenCalledTimes(1)
            await settle(0, outcome)
            expectNoCopyFeedback()
            suspended = undefined
            await act(async () => { gate.resolve(undefined) })
            await resolveRead(1); await complete(firstText)
            expectNoCopyFeedback()
            expect(inputs).toHaveLength(2)
        })
    }

    it('hides old successful feedback in the new layout before old passive cleanup', async () => {
        await ready(); await clickCopy(); await success(0)
        const previousPorts = ports.filter((port) => port.messages.size > 0)
        let observed = false
        props.runtime = runtime()
        layoutDelivery = () => {
            layoutDelivery = undefined
            expect(previousPorts.every((port) => port.messages.size > 0)).toBe(true)
            expectNoCopyFeedback()
            button('Copy').click()
            expect(write).toHaveBeenCalledTimes(1)
            observed = true
        }
        await render()
        expect(observed).toBe(true)
        await resolveRead(1); await complete()
        expectNoCopyFeedback()
    })

    it('expands the actual compact shell, pins and rerenders geometry and callbacks without restarting Copy or translation', async () => {
        shell = true; props.layout = 'compact'
        await ready()
        const copyButton = button('Copy')
        expect(copyButton.disabled).toBe(false)
        await clickCopy()
        await act(async () => { element.querySelector<HTMLButtonElement>('[aria-label="Show the full card"]')!.click() })
        expect(props.layout).toBe('standard')
        expect(button('Copy')).toBe(copyButton)
        await emitDisplay(); await emitDisplay(1)
        locale = 'zh-CN'
        props.selection = { ...props.selection, rect: { ...props.selection.rect, left: 200 } }
        props.onClose = vi.fn(); props.onLayout = vi.fn()
        document.documentElement.dataset.theme = 'dark'
        await render()
        await act(async () => { element.querySelector<HTMLButtonElement>('.ai-card__pin')!.click() })
        await success(0)
        expect(copied()).toBe(true)
        expect(element.textContent).toContain('设置已更新')
        expect(reads).toHaveLength(1)
        expect(inputs).toHaveLength(1)
        expect(copies).toHaveLength(1)
        Reflect.deleteProperty(document.documentElement.dataset, 'theme')
    })

    it('localizes current failure while retaining it through display-only changes and clearing it on Retry', async () => {
        await ready(); await clickCopy(); await failure(0)
        locale = 'zh-CN'; await render(); await emitDisplay()
        expect(element.textContent).toContain('无法复制。请选中文字后手动复制。')
        expect([...element.querySelectorAll('[role="status"]')].filter((node) => node.textContent === '无法复制。请选中文字后手动复制。')).toHaveLength(1)
        locale = 'en'; await render(); await retry()
        expectNoCopyFeedback()
        expect(inputs).toHaveLength(1)
        expect(reads).toHaveLength(2)
    })
})
