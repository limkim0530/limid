import { lexMarkdown } from '../markdown/lex-markdown'
import { setImmediate as nextTask } from 'node:timers/promises'
import type { QuickCardPosition, SettingsProjectionV1 } from '@limid/contracts'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentScriptContext } from 'wxt/utils/content-script-context'
import type * as PositionNearRect from '../selection/position-near-rect'
import type * as MarkdownRenderer from '../markdown/QuickMarkdownView'
import type { MarkdownViewProps } from '../markdown/markdown-view-props'
import type { SelectionSnapshot } from '../selection/selection-snapshot'
import type { SelectionWritebackResult } from '../selection/selection-writeback'
import type * as SpeechAdapter from '../../platform/web-speech/web-speech-synthesizer'
import { inlineDictionary } from '../../test-utils/inline-speech'
import { createQuickUiApi } from './mount-quick-ui'
import { mountContextualLookupUi } from '../contextual-lookup/mount-contextual-lookup-ui'
vi.mock('../contextual-lookup/load-contextual-lookup-ui', () => ({ loadContextualLookupUi: async () => ({ mount: mountContextualLookupUi }) }))
import type { QuickUiHandle, QuickUiOpenOptions } from './quick-ui-api'

/**
 * The mounted card: pin rules, the title bar as drag handle, placement modes, in-place refresh and the compact
 * layout. WXT's shadow-root helper, the floating positioning and the settings port are replaced; the React tree,
 * the clients and the worker protocol are the production ones over a fake runtime.
 */
const positions = vi.hoisted(() => ({ deferred: false, point: { x: 100, y: 120 }, pending: [] as ((point: { x: number; y: number }) => void)[] }))
const rendererFault = vi.hoisted(() => ({ enabled: false }))
const mountedVisuals = vi.hoisted(() => ([] as { fontSize: string | undefined; density: string | undefined; accent: string | undefined }[]))
const displaySubscriptions = vi.hoisted(() => ({ starts: 0, stops: 0, listeners: [] as { active: boolean; listener: (projection: SettingsProjectionV1) => void }[] }))
const speechRecording = vi.hoisted(() => ({ enabled: false, calls: [] as { request: SpeechAdapter.SpeakRequest; signal: AbortSignal; resolve: () => void }[] }))

vi.mock('../../platform/web-speech/web-speech-synthesizer', async importOriginal => {
    const actual = await importOriginal<typeof SpeechAdapter>()
    return { ...actual, createWebSpeechSynthesizer: () => !speechRecording.enabled ? actual.createWebSpeechSynthesizer() : {
        available: true, voices: async () => [], cancel: vi.fn(),
        speak: (request: SpeechAdapter.SpeakRequest, signal: AbortSignal) => new Promise<void>(resolve => { speechRecording.calls.push({ request, signal, resolve }) }),
    } }
})

vi.mock('../markdown/QuickMarkdownView', async (importOriginal) => {
    const actual = await importOriginal<typeof MarkdownRenderer>()
    return { ...actual, default: (props: MarkdownViewProps) => {
        if (rendererFault.enabled) throw new Error('Controlled renderer failure')
        return createElement(actual.default, props)
    } }
})

vi.mock('../selection/position-near-rect', async (importOriginal) => ({
    ...await importOriginal<typeof PositionNearRect>(),
    positionNearRect: () => positions.deferred ? new Promise((resolve) => { positions.pending.push(resolve) }) : Promise.resolve(positions.point),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
    createShadowRootUi: (_ctx: unknown, options: { name: string; onMount: (container: HTMLElement) => unknown; onRemove?: (mounted: unknown) => void }) => {
        const host = document.createElement(options.name)
        const shadow = host.attachShadow({ mode: 'open' })
        const container = document.createElement('div')
        shadow.append(container)
        let mounted: unknown
        return Promise.resolve({
            shadowHost: host,
            shadow,
            uiContainer: container,
            mount: () => { mountedVisuals.push({ fontSize: host.dataset.fontSize, density: host.dataset.density, accent: host.dataset.accent }); document.body.append(host); mounted = options.onMount(container) },
            remove: () => { options.onRemove?.(mounted); host.remove(); mounted = undefined },
            get mounted() { return mounted },
        })
    },
}))

vi.mock('../../platform/chrome/runtime/settings-notifications', () => ({ subscribeSettingsProjection: (listener: (projection: SettingsProjectionV1) => void) => {
    const registration = { active: true, listener }
    displaySubscriptions.starts += 1
    displaySubscriptions.listeners.push(registration)
    return () => { if (registration.active) { registration.active = false; displaySubscriptions.stops += 1 } }
}, subscribeVocabularyChanges: () => () => undefined }))

interface FakePort {
    posted: { type: string; requestId?: string; payload?: { text?: string } }[]
    disconnected: boolean
    emit(message: unknown): void
}

const projection: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'p1', defaultModelId: 'model',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'zh-Hans' },
    speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}

let ports: FakePort[]
let sent: { type: string; payload?: unknown }[]
let projectionReply: unknown
let closes: number
let handle: QuickUiHandle
// Like WXT's context, `onInvalidated` hands back a function that removes the listener.
const ctx = { isInvalid: false, onInvalidated: () => () => undefined } as unknown as ContentScriptContext

function snapshot(text: string): SelectionSnapshot {
    return { text, rect: { left: 40, top: 60, right: 140, bottom: 76, width: 100, height: 16 }, capturedAt: 1 }
}

beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    ports = []
    sent = []
    closes = 0
    projectionReply = { version: 1, type: 'settings.projection', payload: projection }
    rendererFault.enabled = false
    positions.deferred = false
    positions.pending = []
    mountedVisuals.length = 0
    displaySubscriptions.starts = 0
    displaySubscriptions.stops = 0
    displaySubscriptions.listeners = []
    speechRecording.enabled = false
    speechRecording.calls = []
    Object.assign(globalThis, {
        ResizeObserver: class { observe(): void { /* layout is not simulated */ } disconnect(): void { /* nothing observed */ } },
        chrome: {
            runtime: {
                sendMessage: (message: { type: string; payload?: unknown }) => {
                    sent.push(message)
                    switch (message.type) {
                        case 'settings.projection.get': return Promise.resolve(projectionReply)
                        case 'vocabulary.lookup': return Promise.resolve({ version: 1, type: 'vocabulary.lookup', payload: {} })
                        default: return Promise.resolve({ version: 1, type: 'ok' })
                    }
                },
                connect: () => {
                    const messageListeners = new Set<(message: unknown) => void>()
                    const port = {
                        posted: [] as FakePort['posted'],
                        disconnected: false,
                        postMessage: (message: FakePort['posted'][number]) => { port.posted.push(message) },
                        disconnect: () => { port.disconnected = true },
                        onMessage: { addListener: (listener: (message: unknown) => void) => messageListeners.add(listener), removeListener: (listener: (message: unknown) => void) => messageListeners.delete(listener) },
                        onDisconnect: { addListener: () => undefined, removeListener: () => undefined },
                        emit: (message: unknown) => { for (const listener of messageListeners) listener(message) },
                    }
                    ports.push(port)
                    return port
                },
            },
        },
    })
})

afterEach(async () => {
    await act(async () => { handle.close() })
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

async function open(options: Partial<QuickUiOpenOptions> = {}): Promise<{ host: HTMLElement; shadow: ShadowRoot }> {
    await act(async () => {
        handle = await createQuickUiApi().open({
            ctx, selection: snapshot('The quick brown fox jumps over the lazy dog.'), theme: 'system', locale: 'en', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null },
            layout: 'standard', pinned: false, placement: 'selection', onClose: () => { closes += 1 }, ...options,
        })
    })
    const host = document.querySelector<HTMLElement>('limid-quick-ui')
    if (!host?.shadowRoot) throw new Error('card not mounted')
    return { host, shadow: host.shadowRoot }
}

/** The request the current content started, answered with a completed result. */
async function complete(text: string): Promise<void> {
    const port = ports.at(-1)!
    const start = port.posted.filter((message) => message.type === 'translation.start').at(-1)!
    await act(async () => {
        port.emit({ version: 1, type: 'translation.started', requestId: start.requestId })
        port.emit({ version: 1, type: 'translation.resolved', requestId: start.requestId, payload: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p1', modelId: 'model', actionId: 'translate', outputRenderingFormat: 'inherit', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] } })
        port.emit({ version: 1, type: 'translation.completed', requestId: start.requestId, payload: { text } })
    })
}

function button(shadow: ShadowRoot, name: string): HTMLButtonElement {
    const found = Array.from(shadow.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === name || node.textContent === name || name === 'Retry' && node.getAttribute('aria-label') === 'Translate again')
    if (!found) throw new Error(`Missing button: ${name}`)
    return found
}

async function expectOriginal(shadow: ShadowRoot, text: string): Promise<void> {
    expect(shadow.querySelector('.ai-card__source')).toBeNull()
    if (shadow.querySelector('.ai-card')?.getAttribute('data-layout') === 'compact') {
        expect(shadow.querySelector('textarea')).toBeNull()
        return
    }
    const field = shadow.querySelector<HTMLTextAreaElement>('.ai-card__lookup-source textarea')
    expect(field?.readOnly).toBe(true)
    expect(field?.value).toBe(text)
}

function bracketKey(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ctrlKey: true, key: '[', ...init })
    target.dispatchEvent(event)
    return event
}

function pointer(type: string, target: EventTarget, x: number, y: number, init: { pointerId?: number; button?: number; ctrlKey?: boolean } = {}): MouseEvent {
    const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y, button: init.button ?? 0, ctrlKey: init.ctrlKey ?? false })
    Object.defineProperties(event, { pointerId: { value: init.pointerId ?? 1 }, pointerType: { value: 'mouse' }, isPrimary: { value: true } })
    target.dispatchEvent(event)
    return event
}

function position(host: HTMLElement): { x: number; y: number } {
    return { x: Number.parseFloat(host.style.getPropertyValue('--limid-x')), y: Number.parseFloat(host.style.getPropertyValue('--limid-y')) }
}

const positionRequests = (): unknown[] => sent.filter((message) => message.type === 'quick-card.position.set').map((message) => message.payload)

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
    return { promise, resolve, reject }
}
const requests = (): number => ports.reduce((sum, port) => sum + port.posted.filter(message => message.type === 'translation.start').length, 0)
const defaultsReads = (): number => sent.filter(message => message.type === 'settings.projection.get').length
const navigation = (shadow: ShadowRoot, direction: -1 | 1): HTMLButtonElement => button(shadow, direction === -1 ? 'Back' : 'Forward')

describe('mounted Quick contextual card ownership', () => {
    const selectWord = async (shadow: ShadowRoot): Promise<void> => {
        await act(async () => {
            const field = shadow.querySelector('textarea')!
            field.focus(); field.setSelectionRange(field.value.indexOf('bank'), field.value.indexOf('bank') + 4)
            field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, composed: true, key: 'ArrowRight' }))
        })
    }
    it('uses the saved read-aloud preference across cards and restores context without new speech', async () => {
        speechRecording.enabled = true
        projectionReply = { version: 1, type: 'settings.projection', payload: { ...projection, rendering: { ...projection.rendering, readLookupAloud: true } } }
        const { host, shadow } = await open({ layout: 'compact', pinned: true, selection: snapshot('First bank near bank.') })
        await complete('parent raw')
        expect(shadow.querySelector('textarea')).toBeNull()
        await act(async () => button(shadow, 'Show the full card').click())
        expect(requests()).toBe(1)
        await selectWord(shadow)
        await act(async () => button(shadow, 'Look up').click())
        await complete('context raw')
        expect(host.dataset.layout).toBe('standard')
        expect(speechRecording.calls.map(call => call.request.text)).toEqual(['bank'])
        await act(async () => { handle.update({ selection: snapshot('Next bank sentence.') }) })
        await complete('new source')
        expect(host.dataset.layout).toBe('compact')
        await act(async () => { navigation(shadow, -1).click() })
        expect(host.dataset.layout).toBe('standard')
        expect(shadow.textContent).toContain('Lookup: bank')
        expect(shadow.querySelector('input[type=checkbox]')).toBeNull()
        expect(speechRecording.calls).toHaveLength(1)
        expect(requests()).toBe(3)
        await act(async () => { handle.close() })
        const next = await open({ layout: 'standard', selection: snapshot('Fresh bank sentence.') })
        await complete('fresh')
        await selectWord(next.shadow)
        await act(async () => button(next.shadow, 'Look up').click())
        await complete('fresh lookup')
        expect(speechRecording.calls.map(call => call.request.text)).toEqual(['bank', 'bank'])
    })

    it('preserves the readonly range through visual updates and cancels it with Escape', async () => {
        const { shadow } = await open({ selection: snapshot('First bank near bank.') })
        await complete('parent')
        const field = shadow.querySelector('textarea')!
        await selectWord(shadow)
        await act(async () => { handle.setTheme('dark'); handle.setAppearance({ fontSize: 'large', density: 'compact', accentColor: null }) })
        expect(shadow.querySelector('textarea')).toBe(field)
        expect(button(shadow, 'Look up').disabled).toBe(false)
        const before = defaultsReads()
        await act(async () => {
            button(shadow, 'Look up').focus()
            shadow.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }))
        })
        expect(shadow.activeElement).toBe(field)
        expect(shadow.querySelector('.ai-card__lookup-actions')?.hasAttribute('hidden')).toBe(true)
        expect(defaultsReads()).toBe(before)
        expect(requests()).toBe(1)
    })
})

describe('mounted visual preferences preserve the content owner', () => {
    it.each(['standard', 'compact'] as const)('applies appearance before mounting %s and keeps Copied, the port and DOM through A / B / null', async (layout) => {
        const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
        const write = vi.fn(async () => undefined)
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
        try {
            const { host, shadow } = await open({ layout, pinned: true, appearance: { fontSize: 'large', density: 'compact', accentColor: '#ffff00' } })
            expect(mountedVisuals).toEqual([{ fontSize: 'large', density: 'compact', accent: 'custom' }])
            await complete('Raw **text**\n第二行')
            if (layout === 'compact') await act(async () => { button(shadow, 'Show the full card').click() })
            await expectOriginal(shadow, 'The quick brown fox jumps over the lazy dog.')
            const result = shadow.querySelector('.ai-card__result'), original = shadow.querySelector('.ai-card__lookup-source textarea')
            await act(async () => { button(shadow, 'Copy').click() })
            const copy = button(shadow, 'Copied')
            copy.focus()
            const before = structuredClone(sent)
            const port = ports[0]!
            const starts = port.posted.filter((message) => message.type === 'translation.start')
            await act(async () => {
                handle.setAppearance({ fontSize: 'default', density: 'comfortable', accentColor: '#000000' })
                handle.setAppearance({ fontSize: 'default', density: 'comfortable', accentColor: '#000000' })
                handle.setAppearance({ fontSize: 'large', density: 'compact', accentColor: null })
                handle.setAppearance({ fontSize: 'large', density: 'compact', accentColor: null, cardOpacity: 70 })
            })
            expect(host.style.getPropertyValue('--ui-card-opacity')).toBe('70%')
            expect(host.dataset.fontSize).toBe('large')
            expect(host.dataset.density).toBe('compact')
            expect(host.dataset.accent).toBeUndefined()
            expect(host.dataset.layout).toBe('standard')
            expect(shadow.querySelector('.ai-card__result')).toBe(result)
            expect(shadow.querySelector('.ai-card__lookup-source textarea')).toBe(original)
            expect(shadow.querySelector('.ai-card__source')).toBeNull()
            expect(shadow.textContent).toContain('Raw **text**\n第二行')
            expect(button(shadow, 'Copied')).toBe(copy)
            expect(shadow.activeElement).toBe(copy)
            expect(handle.isPinned()).toBe(true)
            expect(ports).toEqual([port])
            expect(port.posted.filter((message) => message.type === 'translation.start')).toEqual(starts)
            expect(sent).toEqual(before)
            expect(positionRequests()).toEqual([])
            expect(write).toHaveBeenCalledExactlyOnceWith('Raw **text**\n第二行')
            for (const property of Array.from(host.style)) expect(property).not.toMatch(/^--ui-accent-/)
        } finally {
            if (previous) Object.defineProperty(navigator, 'clipboard', previous)
            else Reflect.deleteProperty(navigator, 'clipboard')
        }
    })

    it('invalidates older asynchronous positions on each size change and ignores updates after close', async () => {
        const { host } = await open()
        positions.deferred = true
        await act(async () => {
            handle.setAppearance({ fontSize: 'large', density: 'comfortable', accentColor: null })
            handle.setAppearance({ fontSize: 'large', density: 'compact', accentColor: null })
        })
        expect(positions.pending).toHaveLength(2)
        await act(async () => { positions.pending[1]!({ x: 200, y: 220 }) })
        expect(position(host)).toEqual({ x: 200, y: 220 })
        await act(async () => { positions.pending[0]!({ x: 500, y: 500 }) })
        expect(position(host)).toEqual({ x: 200, y: 220 })
        await act(async () => { handle.close() })
        const before = host.getAttribute('style')
        handle.setAppearance({ fontSize: 'default', density: 'comfortable', accentColor: '#ffffff' })
        expect(host.getAttribute('style')).toBe(before)
        expect(positions.pending).toHaveLength(2)
        expect(positionRequests()).toEqual([])
    })

    it('repositions an edge anchor, keeps a live drag held and saves only the actual completed drag', async () => {
        const { host, shadow } = await open({ pinned: true, placement: 'remembered', position: { x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 16 } } })
        const width = Object.getOwnPropertyDescriptor(window, 'innerWidth')!, height = Object.getOwnPropertyDescriptor(window, 'innerHeight')!
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
        vi.spyOn(host, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: 360, bottom: host.dataset.fontSize === 'large' ? 280 : 220, width: 360, height: host.dataset.fontSize === 'large' ? 280 : 220, toJSON: () => undefined }))
        try {
            await act(async () => { handle.setAppearance({ fontSize: 'large', density: 'compact', accentColor: null }) })
            expect(position(host)).toEqual({ x: 640, y: 472 })
            const title = shadow.querySelector<HTMLElement>('.ai-card__header')!
            await act(async () => { pointer('pointerdown', title, 650, 482); pointer('pointermove', title, 700, 520) })
            const held = position(host)
            await act(async () => { handle.setAppearance({ fontSize: 'default', density: 'comfortable', accentColor: '#ffffff' }) })
            expect(position(host)).toEqual(held)
            expect(host.hasAttribute('data-dragging')).toBe(true)
            expect(positionRequests()).toEqual([])
            await act(async () => { pointer('pointermove', title, 680, 540); pointer('pointerup', title, 680, 540) })
            expect(host.hasAttribute('data-dragging')).toBe(false)
            expect(positionRequests()).toHaveLength(1)
        } finally {
            Object.defineProperty(window, 'innerWidth', width)
            Object.defineProperty(window, 'innerHeight', height)
        }
    })

    it('keeps a pending keyboard position save through a visual update', async () => {
        const { shadow } = await open({ pinned: true, placement: 'remembered' })
        vi.useFakeTimers()
        try {
            await act(async () => { shadow.querySelector('.ai-card__handle')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
            await act(async () => { handle.setAppearance({ fontSize: 'large', density: 'compact', accentColor: '#aa00ff' }) })
            expect(positionRequests()).toEqual([])
            await act(async () => { vi.advanceTimersByTime(499) })
            expect(positionRequests()).toEqual([])
            await act(async () => { vi.advanceTimersByTime(1) })
            expect(positionRequests()).toHaveLength(1)
        } finally { vi.useRealTimers() }
    })
})

describe('pinned cards', () => {
    it('closes an unpinned card on any press outside it or on any Escape', async () => {
        await open()
        await act(async () => {
            pointer('pointerdown', document.body, 5, 5)
            document.body.dispatchEvent(new MouseEvent('mousedown', { detail: 1, bubbles: true, composed: true }))
        })
        expect(closes).toBe(1)
        await open()
        // Escape that ends an input method's composition on the page; macOS reports the key under its own name.
        await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, composed: true })) })
        expect(closes).toBe(1)
        await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })) })
        expect(closes).toBe(2)
    })

    it('keeps a pinned card through outside presses and the page Escape; Escape inside and × still close it', async () => {
        const { shadow } = await open({ pinned: true })
        expect(handle.isPinned()).toBe(true)
        expect(button(shadow, 'Unpin card').getAttribute('aria-pressed')).toBe('true')
        await act(async () => {
            pointer('pointerdown', document.body, 5, 5)
            document.body.dispatchEvent(new MouseEvent('mousedown', { detail: 1, bubbles: true, composed: true }))
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }))
        })
        expect(closes).toBe(0)
        await act(async () => { button(shadow, 'Unpin card').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })) })
        expect(closes).toBe(1)
        expect(handle.isPinned()).toBe(false)
        expect(handle.update({ selection: snapshot('Too late.') })).toBe(false)
        const second = await open({ pinned: true })
        await act(async () => { button(second.shadow, 'Close').click() })
        expect(closes).toBe(2)
    })

    it('drops its invalidation listener when it closes, so closed cards are not kept alive by the context', async () => {
        const stop = vi.fn()
        await open({ ctx: { isInvalid: false, onInvalidated: () => stop } as unknown as ContentScriptContext })
        expect(stop).not.toHaveBeenCalled()
        await act(async () => { handle.close() })
        expect(stop).toHaveBeenCalledOnce()
    })

    it('toggles the pin of this card only, without writing anything', async () => {
        const { shadow } = await open()
        await act(async () => { button(shadow, 'Pin card').click() })
        expect(handle.isPinned()).toBe(true)
        expect(button(shadow, 'Unpin card').getAttribute('aria-pressed')).toBe('true')
        await act(async () => { pointer('pointerdown', document.body, 5, 5) })
        expect(closes).toBe(0)
        await act(async () => { button(shadow, 'Unpin card').click() })
        expect(handle.isPinned()).toBe(false)
        expect(sent.map((message) => message.type)).toEqual(['settings.projection.get'])
    })

    it('refreshes in place: the old request ends with its content, the new text is requested, the position stays', async () => {
        const { host, shadow } = await open({ pinned: true })
        await complete('旧的结果')
        expect(shadow.textContent).toContain('旧的结果')
        const before = position(host)
        let updated = false
        await act(async () => { updated = handle.update({ selection: { ...snapshot('Second sentence here.'), rect: { left: 600, top: 500, right: 700, bottom: 516, width: 100, height: 16 } } }) })
        expect(updated).toBe(true)
        expect(ports[0]!.disconnected).toBe(true)
        expect(ports).toHaveLength(2)
        expect(ports[1]!.posted.find((message) => message.type === 'translation.start')?.payload?.text).toBe('Second sentence here.')
        expect(shadow.textContent).not.toContain('旧的结果')
        await expectOriginal(shadow, 'Second sentence here.')
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('connecting')
        expect(position(host)).toEqual(before)
        // "Save word" and the hand-off after the refresh carry the new text and nothing of the old result.
        await complete('新的结果')
        const lookups = sent.filter((message) => message.type === 'vocabulary.lookup').map((message) => (message.payload as { term: string }).term)
        expect(lookups.at(-1)).toBe('Second sentence here.')
        await act(async () => { button(shadow, 'Save word').click() })
        expect(sent.find((message) => message.type === 'vocabulary.collect')?.payload).toMatchObject({ term: 'Second sentence here.', description: '新的结果' })
        await act(async () => { button(shadow, 'Open in side panel').click() })
        const handoff = sent.find((message) => message.type === 'workbench.handoff')?.payload as { text: string; result: string }
        expect(handoff).toMatchObject({ text: 'Second sentence here.', result: '新的结果' })
    })

    it('keeps keyboard focus in a pinned card whose focused content is replaced in place, so Escape still closes it', async () => {
        const { shadow } = await open({ pinned: true })
        await complete('结果')
        button(shadow, 'Copy').focus()
        expect(shadow.activeElement?.getAttribute('aria-label')).toBe('Copy')
        await act(async () => { handle.update({ selection: snapshot('Next sentence.') }) })
        const focused = shadow.activeElement
        expect(focused?.getAttribute('aria-label')).toBe('Move card (arrow keys)')
        await act(async () => { focused!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })) })
        expect(closes).toBe(1)
    })

    it('replaces a failed content area with a placeholder, keeps the title bar, and recovers on the next selection', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        projectionReply = { version: 1, type: 'settings.projection', payload: { ...projection, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } } }
        rendererFault.enabled = true
        const { shadow } = await open({ pinned: true })
        await complete('crash')
        expect(shadow.querySelector('[role="alert"]')?.textContent).toBe('This result could not be displayed. Select text again to start over.')
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('failed')
        expect(button(shadow, 'Unpin card')).toBeDefined()
        rendererFault.enabled = false
        projectionReply = { version: 1, type: 'settings.projection', payload: projection }
        await act(async () => { handle.update({ selection: snapshot('Recovered sentence.') }) })
        await complete('恢复了')
        expect(shadow.textContent).toContain('恢复了')
        expect(shadow.querySelector('[role="alert"]')).toBeNull()
        errors.mockRestore()
    })

    it('places Settings in the standard header and Open in side panel immediately left of Retry in the footer', async () => {
        const { shadow } = await open({ layout: 'compact' })
        await complete('精简结果')
        const headerLabels = () => Array.from(shadow.querySelectorAll('.ai-card__header-actions button')).map((node) => node.getAttribute('aria-label'))
        const footerLabels = () => Array.from(shadow.querySelectorAll('.ai-card__primary-actions button')).map((node) => node.getAttribute('aria-label'))
        expect(headerLabels()).toEqual(['Pin card', 'Show the full card', 'Close'])
        expect(footerLabels()).not.toContain('Open in side panel')
        await act(async () => { button(shadow, 'Show the full card').click() })
        expect(headerLabels()).toEqual(['Pin card', 'Return to compact card', 'Settings', 'Close'])
        expect(footerLabels().slice(-2)).toEqual(['Open in side panel', 'Translate again'])
        await act(async () => { button(shadow, 'Settings').click() })
        expect(sent.filter((message) => message.type === 'options.open')).toHaveLength(1)
    })
})

describe('moving the card', () => {
    it('drags from the title bar but not from its buttons, and stays inside the viewport', async () => {
        const { host, shadow } = await open()
        expect(position(host)).toEqual({ x: 100, y: 120 })
        const header = shadow.querySelector('.ai-card__header')!
        await act(async () => { pointer('pointerdown', button(shadow, 'Pin card'), 110, 125) })
        await act(async () => { pointer('pointermove', header, 300, 300) })
        expect(position(host)).toEqual({ x: 100, y: 120 })
        let down!: MouseEvent
        await act(async () => { down = pointer('pointerdown', header, 110, 125) })
        expect(down.defaultPrevented).toBe(true)
        expect(host.hasAttribute('data-dragging')).toBe(true)
        await act(async () => { pointer('pointermove', header, 210, 145) })
        expect(position(host)).toEqual({ x: 200, y: 140 })
        await act(async () => { pointer('pointermove', header, -500, -500) })
        expect(position(host)).toEqual({ x: 8, y: 8 })
        await act(async () => { pointer('pointerup', header, -500, -500) })
        expect(host.hasAttribute('data-dragging')).toBe(false)
        await act(async () => { pointer('pointermove', header, 400, 400) })
        expect(position(host)).toEqual({ x: 8, y: 8 })
        // Placement near the selection remembers nothing.
        expect(positionRequests()).toEqual([])
    })

    it('drops a selection position that arrives after the drag started', async () => {
        positions.deferred = true
        let opening!: Promise<QuickUiHandle>
        await act(async () => {
            opening = createQuickUiApi().open({ ctx, selection: snapshot('Deferred.'), theme: 'system', locale: 'en', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, layout: 'standard', pinned: false, placement: 'selection', onClose: () => { closes += 1 } })
            await nextTask()
        })
        // The first render asks again; only the newest request may place the card.
        await act(async () => {
            for (const resolve of positions.pending.splice(0)) resolve({ x: 100, y: 120 })
            handle = await opening
        })
        const host = document.querySelector<HTMLElement>('limid-quick-ui')!
        const shadow = host.shadowRoot!
        expect(position(host)).toEqual({ x: 100, y: 120 })
        // A layout change asks for a new position near the selection, but the user grabs the card first.
        await complete('结果')
        const header = shadow.querySelector('.ai-card__header')!
        await act(async () => { pointer('pointerdown', header, 110, 130); pointer('pointermove', header, 410, 330); pointer('pointerup', header, 410, 330) })
        expect(position(host)).toEqual({ x: 400, y: 320 })
        await act(async () => { for (const resolve of positions.pending.splice(0)) resolve({ x: 100, y: 120 }) })
        expect(position(host)).toEqual({ x: 400, y: 320 })
        // A window resize keeps the held position, only clamped.
        await act(async () => { window.dispatchEvent(new Event('resize')) })
        expect(position(host)).toEqual({ x: 400, y: 320 })
    })

    it('remembers the nearest edges after a drag when the placement is remembered, and opens there next time', async () => {
        const { host, shadow } = await open({ placement: 'remembered' })
        const header = shadow.querySelector('.ai-card__header')!
        await act(async () => { pointer('pointerdown', header, 110, 130); pointer('pointermove', header, 900, 700); pointer('pointerup', header, 900, 700) })
        // jsdom: a 1024 × 768 window and a card without layout, so the right / bottom offsets equal the distance of its corner.
        expect(positionRequests()).toEqual([{ x: { edge: 'right', offset: 1024 - 890 }, y: { edge: 'bottom', offset: 768 - 690 } }])
        // A click on the title bar without moving saves nothing.
        await act(async () => { pointer('pointerdown', header, 900, 700); pointer('pointerup', header, 900, 700) })
        expect(positionRequests()).toHaveLength(1)
        await act(async () => { handle.close() })
        expect(host.isConnected).toBe(false)
        const anchor: QuickCardPosition = { x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 40 } }
        const next = await open({ placement: 'remembered', position: anchor })
        // jsdom has no layout, so the card measures 0 × 0: right 24 / bottom 40 puts its corner at 1000, 728.
        expect(position(next.host)).toEqual({ x: 1000, y: 728 })
    })

    it('starts no drag from a Control-click on macOS, which opens the context menu', async () => {
        const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
        try {
            const { host, shadow } = await open({ placement: 'remembered' })
            const handleElement = shadow.querySelector<HTMLElement>('.ai-card__handle')!
            const start = position(host)
            const drag = (ctrlKey: boolean): void => act(() => {
                pointer('pointerdown', handleElement, 200, 200, { ctrlKey })
                pointer('pointermove', handleElement, 240, 230)
                pointer('pointerup', handleElement, 240, 230)
            })
            drag(true)
            expect(position(host)).toEqual(start)
            drag(false)
            expect(position(host)).toEqual({ x: start.x + 40, y: start.y + 30 })
        } finally {
            userAgent.mockRestore()
        }
    })

    it('moves with the arrow keys from the focused handle, without scrolling the page, and saves once the keys rest', async () => {
        vi.useFakeTimers()
        try {
            const { host, shadow } = await open({ placement: 'remembered' })
            const handleElement = shadow.querySelector<HTMLElement>('.ai-card__handle')!
            expect(handleElement.getAttribute('aria-label')).toBe('Move card (arrow keys)')
            expect(handleElement.tabIndex).toBe(0)
            const key = (init: KeyboardEventInit): KeyboardEvent => {
                const event = new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ...init })
                act(() => { handleElement.dispatchEvent(event) })
                return event
            }
            expect(key({ key: 'ArrowRight' }).defaultPrevented).toBe(true)
            expect(key({ key: 'ArrowDown', shiftKey: true }).defaultPrevented).toBe(true)
            expect(key({ key: 'Enter' }).defaultPrevented).toBe(false)
            expect(position(host)).toEqual({ x: 116, y: 184 })
            vi.advanceTimersByTime(499)
            expect(positionRequests()).toHaveLength(0)
            vi.advanceTimersByTime(1)
            expect(positionRequests()).toEqual([{ x: { edge: 'left', offset: 116 }, y: { edge: 'top', offset: 184 } }])
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('compact cards', () => {
    it('shows the result and Copy under a narrow title bar, and expands in place without a new request', async () => {
        const { host, shadow } = await open({ layout: 'compact' })
        expect(host.getAttribute('data-layout')).toBe('compact')
        await complete('精简结果')
        expect(shadow.querySelector('.ai-card__source')).toBeNull()
        const copy = button(shadow, 'Copy')
        expect(copy.disabled).toBe(false)
        expect(shadow.textContent).toContain('精简结果')
        await act(async () => { button(shadow, 'Show the full card').click() })
        expect(host.getAttribute('data-layout')).toBe('standard')
        await expectOriginal(shadow, 'The quick brown fox jumps over the lazy dog.')
        expect(button(shadow, 'Copy')).toBe(copy)
        expect(shadow.textContent).toContain('精简结果')
        expect(ports).toHaveLength(1)
        expect(ports[0]!.posted.filter((message) => message.type === 'translation.start')).toHaveLength(1)
        // The next selection in place goes back to the preferred layout.
        await act(async () => { handle.update({ selection: snapshot('Next.') }) })
        expect(host.getAttribute('data-layout')).toBe('compact')
    })

    it('keeps the error and its action, and offers Retry for retryable failures', async () => {
        const { shadow } = await open({ layout: 'compact' })
        const port = ports[0]!
        const start = port.posted.find((message) => message.type === 'translation.start')!
        await act(async () => { port.emit({ version: 1, type: 'translation.failed', requestId: start.requestId, payload: { error: { code: 'CONFIG_INVALID', message: 'x', retryable: false, reason: 'provider-missing' } } }) })
        expect(shadow.querySelector('.ai-card__error')?.getAttribute('data-code')).toBe('CONFIG_INVALID')
        expect(button(shadow, 'Open settings')).toBeDefined()
        expect(button(shadow, 'Retry').disabled).toBe(false)
        await act(async () => { handle.update({ selection: snapshot('Again.') }) })
        const next = ports[1]!
        const retryable = next.posted.find((message) => message.type === 'translation.start')!
        await act(async () => { next.emit({ version: 1, type: 'translation.failed', requestId: retryable.requestId, payload: { error: { code: 'NETWORK_FAILED', message: 'x', retryable: true } } }) })
        await act(async () => { button(shadow, 'Retry').click() })
        await act(async () => { /* the projection read */ })
        expect(next.posted.filter((message) => message.type === 'translation.start')).toHaveLength(2)
    })

    it('always uses the standard card for a text control selection, with or without a writeback target', async () => {
        const replaceSelection = (): Promise<SelectionWritebackResult> => Promise.resolve({ ok: true })
        const { host, shadow } = await open({ layout: 'compact', writeback: { available: () => true, subscribe: () => () => undefined, replace: replaceSelection, revoke: vi.fn() }, control: true })
        expect(host.getAttribute('data-layout')).toBe('standard')
        expect(shadow.querySelector<HTMLButtonElement>('.ai-card__picker')).not.toBeNull()
        expect(Array.from(shadow.querySelectorAll('button')).some((node) => node.getAttribute('aria-label') === 'Show the full card')).toBe(false)
        // A read-only field or a cut selection has no writeback target, but is still a text control selection.
        await act(async () => { handle.close() })
        const readOnly = await open({ layout: 'compact', control: true, truncated: true })
        expect(readOnly.host.getAttribute('data-layout')).toBe('standard')
        await expectOriginal(readOnly.shadow, 'The quick brown fox jumps over the lazy dog.')
        expect(readOnly.shadow.querySelector<HTMLButtonElement>('.ai-card__picker')).not.toBeNull()
        expect(readOnly.shadow.querySelector('.ai-card__write')).toBeNull()
    })

    it('keeps keyboard focus in the card when Retry goes away', async () => {
        const { shadow } = await open({ layout: 'compact', pinned: true })
        const port = ports[0]!
        const start = port.posted.find((message) => message.type === 'translation.start')!
        await act(async () => { port.emit({ version: 1, type: 'translation.failed', requestId: start.requestId, payload: { error: { code: 'NETWORK_FAILED', message: 'x', retryable: true } } }) })
        const retry = button(shadow, 'Retry')
        retry.focus()
        await act(async () => { retry.click() })
        expect(Array.from(shadow.querySelectorAll('button')).some((node) => node.textContent === 'Retry')).toBe(false)
        expect(shadow.activeElement?.getAttribute('aria-label')).toBe('Move card (arrow keys)')
    })
})

describe('Quick navigation in the actual mounted card', () => {
    it('keeps one display subscription and adopts only the latest Port display across get, navigation and true Expand', async () => {
        const late = deferred<unknown>()
        projectionReply = late.promise
        const { shadow } = await open({ pinned: true, layout: 'compact', selection: snapshot('A') })
        const receive = (value: SettingsProjectionV1): void => { for (const registration of displaySubscriptions.listeners) if (registration.active) registration.listener(value) }
        await act(async () => { receive({ ...projection, defaultModelId: 'port-model', translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'fr', targetLanguage: 'ja' }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }) })
        await act(async () => { late.resolve({ version: 1, type: 'settings.projection', payload: projection }) })
        expect(ports[0]!.posted.find(message => message.type === 'translation.start')?.payload).toMatchObject({ modelId: 'model', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        await complete('**A bold**')
        expect(shadow.querySelector('.ai-card__result strong')?.textContent).toBe('A bold')
        projectionReply = { version: 1, type: 'settings.projection', payload: projection }
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        await complete('**B bold**')
        await act(async () => { receive({ ...projection, revision: 1, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }) })
        await act(async () => { navigation(shadow, -1).click() })
        expect(shadow.querySelector('.ai-card__result .plain')?.textContent).toBe('**A bold**')
        expect(shadow.textContent).toContain('Settings updated.')
        await act(async () => { button(shadow, 'Show the full card').click(); handle.setLocale('zh-CN') })
        expect(displaySubscriptions.starts).toBe(1)
        expect(displaySubscriptions.stops).toBe(0)
        expect(defaultsReads()).toBe(2)
        expect(requests()).toBe(2)
        await act(async () => { handle.close() })
        expect(displaySubscriptions.stops).toBe(1)
        expect(displaySubscriptions.listeners.every(registration => !registration.active)).toBe(true)
    })

    it.each(['standard', 'compact'] as const)('%s restored inline reading uses original input and current speech preferences, without replay or stale stop', async layout => {
        speechRecording.enabled = true
        projectionReply = { version: 1, type: 'settings.projection', payload: { ...projection, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'fr', targetLanguage: 'ja' } } }
        const { shadow } = await open({ pinned: true, layout, selection: snapshot('Serendipitty') })
        await complete(inlineDictionary({ word: 'serendipity' }))
        await act(async () => { shadow.querySelector<HTMLButtonElement>('.inline-speech')!.click() })
        expect(speechRecording.calls[0]!.request).toMatchObject({ text: 'serendipity', language: 'fr', rate: 1 })
        await act(async () => { handle.update({ selection: snapshot('B sentence') }) })
        await complete('B result')
        expect(speechRecording.calls[0]!.signal.aborted).toBe(true)
        await act(async () => { for (const registration of displaySubscriptions.listeners) if (registration.active) registration.listener({ ...projection, speech: { rate: 2, voices: [{ language: 'fr', voiceURI: 'latest-fr' }] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }) })
        await act(async () => { navigation(shadow, -1).click() })
        expect(speechRecording.calls).toHaveLength(1)
        expect(shadow.querySelectorAll('.inline-speech')).toHaveLength(4)
        await act(async () => { shadow.querySelector<HTMLButtonElement>('.inline-speech')!.click() })
        expect(speechRecording.calls[1]!.request).toMatchObject({ text: 'serendipity', language: 'fr', rate: 2, voiceURI: 'latest-fr' })
        await act(async () => { speechRecording.calls[0]!.resolve() })
        expect(speechRecording.calls[1]!.signal.aborted).toBe(false)
        expect(shadow.querySelector('.inline-speech')?.getAttribute('aria-pressed')).toBe('true')
        expect(defaultsReads()).toBe(2)
        expect(requests()).toBe(2)
        expect(displaySubscriptions.starts).toBe(1)
    })

    it.each(['standard', 'compact'] as const)('%s restores A/B without defaults, requests or hidden result roots, keeping the nav focused', async layout => {
        const { shadow, host } = await open({ pinned: true, layout, selection: snapshot('A') })
        await complete('Raw A **markdown**')
        expect(shadow.querySelector('.ai-card__navigation')).toBeNull()
        const before = position(host)
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        await complete('Raw B')
        const nav = shadow.querySelector('.ai-card__navigation')!
        expect(navigation(shadow, -1).disabled).toBe(false)
        expect(shadow.querySelector('[aria-label="Forward"]')).toBeNull()
        const sentBefore = sent.filter(message => message.type !== 'vocabulary.lookup').map(message => ({ ...message }))
        await act(async () => { navigation(shadow, -1).click() })
        await expectOriginal(shadow, 'A')
        expect(shadow.querySelector('.ai-card__result')?.textContent).toContain('Raw A **markdown**')
        expect(shadow.querySelectorAll('.ai-card__result')).toHaveLength(1)
        expect(shadow.querySelector('.ai-card__restored')).toBeNull()
        expect(shadow.querySelector('.ai-card__navigation')).toBe(nav)
        expect(shadow.activeElement).toBe(nav)
        expect(navigation(shadow, 1).disabled).toBe(false)
        await act(async () => { navigation(shadow, 1).click() })
        await expectOriginal(shadow, 'B')
        expect(shadow.querySelector('.ai-card__result')?.textContent).toContain('Raw B')
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('completed')
        expect(defaultsReads()).toBe(2)
        expect(requests()).toBe(2)
        expect(sent.filter(message => message.type !== 'vocabulary.lookup')).toEqual(sentBefore)
        expect(position(host)).toEqual(before)
        expect(positionRequests()).toEqual([])
    })

    it.each(['standard', 'compact'] as const)('%s restores a long UTF-16 source through its only source view without replay', async layout => {
        const original = '第一行😀 bank\r\nA complete second line with its original punctuation. '.repeat(20)
        const { shadow } = await open({ pinned: true, layout, selection: snapshot(original) })
        await complete('Original result')
        await act(async () => { handle.update({ selection: snapshot('Next source') }) })
        await complete('Next result')
        const starts = ports.flatMap(port => port.posted.filter(message => message.type === 'translation.start'))
        const messages = structuredClone(sent)
        await act(async () => { navigation(shadow, -1).click() })
        if (layout === 'compact') {
            expect(shadow.querySelector('textarea, .ai-card__source')).toBeNull()
            await act(async () => button(shadow, 'Show the full card').click())
        }
        await expectOriginal(shadow, original.replaceAll('\r\n', '\n'))
        expect(starts[0]?.payload?.text).toBe(original)
        expect(ports.flatMap(port => port.posted.filter(message => message.type === 'translation.start'))).toEqual(starts)
        expect(sent).toEqual(messages)
        expect(shadow.querySelector('.ai-card__result')?.textContent).toContain('Original result')
    })

    it('captures a live B delta in the same tick, restores it stopped and ignores its old completion', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('A complete')
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        const b = ports.at(-1)!, request = b.posted.find(message => message.type === 'translation.start')!
        await act(async () => {
            b.emit({ version: 1, type: 'translation.started', requestId: request.requestId })
            b.emit({ version: 1, type: 'translation.resolved', requestId: request.requestId, payload: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p1', modelId: 'model', actionId: 'translate', outputRenderingFormat: 'inherit', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] } })
            b.emit({ version: 1, type: 'translation.delta', requestId: request.requestId, payload: { text: 'B latest partial' } })
            navigation(shadow, -1).click()
        })
        expect(b.disconnected).toBe(true)
        expect(shadow.textContent).toContain('A complete')
        await act(async () => { navigation(shadow, 1).click() })
        expect(shadow.textContent).toContain('B latest partial')
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('cancelled')
        await act(async () => { b.emit({ version: 1, type: 'translation.completed', requestId: request.requestId, payload: { text: 'late wrong result' } }) })
        expect(shadow.textContent).not.toContain('late wrong result')
        expect(defaultsReads()).toBe(2)
        expect(requests()).toBe(2)
    })

    it('abandons a new source preflight and never authorizes its late get after B → A → B', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('A complete')
        const late = deferred<unknown>()
        projectionReply = late.promise
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        expect(requests()).toBe(1)
        await act(async () => { navigation(shadow, -1).click() })
        await act(async () => { navigation(shadow, 1).click() })
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('cancelled')
        await act(async () => { late.resolve({ version: 1, type: 'settings.projection', payload: projection }) })
        expect(requests()).toBe(1)
        expect(shadow.textContent).not.toContain('A complete')
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('cancelled')
        expect(defaultsReads()).toBe(2)
    })

    it('keeps A’s complete result when leaving during Retry preparation and rejects a late changed-input branch', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('original A')
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        await complete('original B')
        await act(async () => { navigation(shadow, -1).click() })
        const late = deferred<unknown>()
        projectionReply = late.promise
        await act(async () => { button(shadow, 'Retry').click() })
        await act(async () => { navigation(shadow, 1).click() })
        await act(async () => { navigation(shadow, -1).click() })
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('completed')
        expect(shadow.textContent).toContain('original A')
        await act(async () => { late.resolve({ version: 1, type: 'settings.projection', payload: { ...projection, defaultModelId: 'changed' } }) })
        expect(requests()).toBe(2)
        expect(navigation(shadow, 1).disabled).toBe(false)
        expect(shadow.textContent).toContain('original A')
    })

    it('Retry retains forward for the same input and branches once for actual new defaults without remounting preflight', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('old A')
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        await complete('old B')
        await act(async () => { navigation(shadow, -1).click() })
        await act(async () => { button(shadow, 'Retry').click() })
        expect(requests()).toBe(3)
        await complete('retried A')
        expect(navigation(shadow, 1).disabled).toBe(false)
        projectionReply = { version: 1, type: 'settings.projection', payload: { ...projection, defaultModelId: 'new-model', translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' } } }
        const oldResult = shadow.querySelector('.ai-card__result')
        await act(async () => { button(shadow, 'Retry').click() })
        expect(requests()).toBe(4)
        expect(defaultsReads()).toBe(4)
        expect(shadow.querySelector('.ai-card__result')).toBe(oldResult)
        expect(ports.at(-1)!.posted.filter(message => message.type === 'translation.start')).toHaveLength(2)
        expect(ports.at(-1)!.posted.filter(message => message.type === 'translation.start').at(-1)?.payload).toMatchObject({ text: 'A', modelId: 'new-model', targetLanguage: 'ja' })
        expect(shadow.querySelector('[aria-label="Forward"]')).toBeNull()
        await act(async () => { navigation(shadow, -1).click() })
        expect(shadow.textContent).toContain('retried A')
        expect(requests()).toBe(4)
        expect(defaultsReads()).toBe(4)
    })

    it('restores each result with the site model that produced it', async () => {
        const note = (shadow: ShadowRoot) => shadow.querySelector('.ai-card__site-model')?.textContent
        const named = (modelId: string, pageModel?: 'missing') => ({ version: 1, type: 'settings.projection', payload: { ...projection, defaultProviderId: 'p2', defaultProviderName: 'Second provider', defaultModelId: modelId, pageModel: pageModel ?? 'set' } })
        projectionReply = named('large-model')
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('Result A')
        expect(note(shadow)).toBe('Site model: Second provider · large-model')
        projectionReply = { version: 1, type: 'settings.projection', payload: projection }
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        await complete('Result B')
        expect(note(shadow)).toBeUndefined()
        projectionReply = named('removed', 'missing')
        await act(async () => { handle.update({ selection: snapshot('C') }) })
        expect(shadow.querySelector('[role=alert]')?.textContent).toContain('no longer exists')
        expect(requests()).toBe(2)
        await act(async () => { navigation(shadow, -1).click() })
        await act(async () => { navigation(shadow, -1).click() })
        expect(shadow.textContent).toContain('Result A')
        expect(note(shadow)).toBe('Site model: Second provider · large-model')
        await act(async () => { navigation(shadow, 1).click() })
        await act(async () => { navigation(shadow, 1).click() })
        // The refusal is restored as it was, without asking again.
        expect(shadow.querySelector('[role=alert]')?.textContent).toContain('no longer exists')
        expect(note(shadow)).toBeUndefined()
        expect([requests(), defaultsReads()]).toEqual([2, 3])
    })

    it('keeps the current action when site defaults change before an explicit refresh', async () => {
        const custom = { id: 'custom-original', name: 'Original site Translate' }
        const configured = { ...projection, actions: [...projection.actions, custom] }
        projectionReply = { version: 1, type: 'settings.projection', payload: { ...configured, pageAction: custom } }
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('Original translated result')
        expect(shadow.textContent).toContain('Original site Translate')
        projectionReply = { version: 1, type: 'settings.projection', payload: { ...configured, pageAction: { id: 'summarize', name: 'Summarize' } } }
        await act(async () => { button(shadow, 'Retry').click() })
        expect(requests()).toBe(2)
        expect(ports.at(-1)!.posted.filter(message => message.type === 'translation.start').at(-1)?.payload).toMatchObject({ text: 'A', actionId: 'custom-original', forceRefresh: true })
        expect(shadow.querySelector<HTMLButtonElement>('.ai-card__picker')?.dataset.value).toBe('custom-original')
        expect(requests()).toBe(2)
        expect(defaultsReads()).toBe(2)
    })

    it('translates the same text into a picked language, keeps it for this text and forgets it for the next one', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        const target = () => shadow.querySelector<HTMLButtonElement>('.ai-card__target')!
        const pick = async (selector: string, value: string): Promise<void> => {
            await act(async () => shadow.querySelector<HTMLButtonElement>(selector)!.click())
            await act(async () => shadow.querySelector<HTMLButtonElement>(`.ai-card__menu [data-value="${value}"]`)!.click())
        }
        const starts = () => ports.flatMap(port => port.posted.filter(message => message.type === 'translation.start').map(message => message.payload))
        await complete('Chinese result')
        expect(target().textContent).toBe('Simplified Chinese')
        await pick('.ai-card__target', 'zh-Hans')
        expect(requests()).toBe(1)
        await pick('.ai-card__target', 'ja')
        expect(shadow.querySelector('.ai-card__menu')).toBeNull()
        expect(starts().at(-1)).toMatchObject({ text: 'A', targetLanguage: 'ja', actionId: 'translate' })
        await complete('Japanese result')
        expect(target().dataset.value).toBe('ja')
        await pick('.ai-card__picker', 'polish')
        expect(starts().at(-1)).toMatchObject({ text: 'A', targetLanguage: 'ja', actionId: 'polish' })
        await complete('Polished Japanese result')
        await act(async () => { button(shadow, 'Retry').click() })
        expect(starts().at(-1)).toMatchObject({ targetLanguage: 'ja', actionId: 'polish', forceRefresh: true })
        await complete('Polished again')
        await act(async () => { navigation(shadow, -1).click() })
        await act(async () => { navigation(shadow, -1).click() })
        expect(shadow.textContent).toContain('Chinese result')
        expect(target().textContent).toBe('Simplified Chinese')
        expect(starts()).toHaveLength(4)
        await act(async () => { navigation(shadow, 1).click() })
        await pick('.ai-card__target', 'auto')
        expect(starts().at(-1)).toMatchObject({ text: 'A', targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' } })
        await complete('Automatic result')
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        expect(starts().at(-1)).toMatchObject({ text: 'B', targetLanguage: 'zh-Hans' })
        expect(sent.some(message => message.type.startsWith('settings.') && message.type !== 'settings.projection.get')).toBe(false)
    })

    it('creates a new forward branch for C after back and never retrieves the discarded B result', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('A result')
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        await complete('B result')
        await act(async () => { navigation(shadow, -1).click() })
        await act(async () => { handle.update({ selection: snapshot('C') }) })
        await complete('C result')
        await act(async () => { navigation(shadow, -1).click() })
        await act(async () => { navigation(shadow, 1).click() })
        await expectOriginal(shadow, 'C')
        expect(shadow.textContent).toContain('C result')
        expect(shadow.textContent).not.toContain('B result')
        expect(shadow.querySelector('[aria-label="Forward"]')).toBeNull()
        expect(requests()).toBe(3)
    })

    it('keeps one card writer across Action and navigation, and replaces it only for a new source', async () => {
        const capability = { available: () => true, subscribe: () => () => undefined, replace: vi.fn(async () => ({ ok: true as const })), revoke: vi.fn() }
        const { shadow } = await open({ pinned: true, control: true, writeback: capability, selection: snapshot('same') })
        await complete('source A')
        await act(async () => shadow.querySelector<HTMLButtonElement>('.ai-card__picker')!.click())
        await act(async () => shadow.querySelector<HTMLButtonElement>('.ai-card__menu [data-value="polish"]')!.click())
        expect(requests()).toBe(2)
        await complete('polished A')
        await act(async () => { navigation(shadow, -1).click() })
        expect(shadow.textContent).toContain('source A')
        expect(capability.revoke).not.toHaveBeenCalled()
        expect(button(shadow, 'Write at cursor').disabled).toBe(false)
        expect(handle.isControlContent()).toBe(true)
        const second = { available: () => true, subscribe: () => () => undefined, replace: vi.fn(async () => ({ ok: true as const })), revoke: vi.fn() }
        await act(async () => { handle.update({ selection: snapshot('same'), control: true, writeback: second }) })
        expect(capability.revoke).toHaveBeenCalledOnce()
        await complete('source B')
        expect(button(shadow, 'Write at cursor').disabled).toBe(false)
        await act(async () => { navigation(shadow, -1).click() })
        expect(shadow.textContent).toContain('source A')
        expect(second.revoke).not.toHaveBeenCalled()
        expect(button(shadow, 'Write at cursor').disabled).toBe(false)
        await act(async () => { button(shadow, 'Write at cursor').click() })
        expect(second.replace).toHaveBeenCalledExactlyOnceWith('source A')
        expect(capability.replace).not.toHaveBeenCalled()
    })

    it('restored A has a current Copy owner and cannot receive the previous A activation’s late feedback', async () => {
        const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
        const late = deferred<undefined>(), write = vi.fn<(text: string) => Promise<void>>()
        write.mockReturnValueOnce(late.promise).mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
        try {
            const { shadow } = await open({ pinned: true, selection: snapshot('A') })
            await complete('Exact **A**\n第二行')
            await act(async () => { button(shadow, 'Copy').click() })
            await act(async () => { handle.update({ selection: snapshot('B') }) })
            await complete('B result')
            await act(async () => { navigation(shadow, -1).click() })
            await act(async () => { button(shadow, 'Copy').click() })
            expect(write.mock.calls.map(([text]) => text)).toEqual(['Exact **A**\n第二行', 'Exact **A**\n第二行'])
            expect(button(shadow, 'Copied')).toBeDefined()
            await act(async () => { late.reject(new Error('late unavailable')) })
            expect(button(shadow, 'Copied')).toBeDefined()
            expect(shadow.textContent).not.toContain('Copy was unavailable')
        } finally { if (previous) Object.defineProperty(navigator, 'clipboard', previous); else Reflect.deleteProperty(navigator, 'clipboard') }
    })

    it.each(['transfer', 'replace'] as const)('%s blocks nav only until terminal and an old terminal cannot close a Kernel replacement', async mutation => {
        const late = deferred<unknown>(), replacement = deferred<SelectionWritebackResult>()
        const originalSend = chrome.runtime.sendMessage
        if (mutation === 'transfer') Object.assign(chrome.runtime, { sendMessage: (message: { type: string; payload?: unknown }) => {
            if (message.type !== 'workbench.handoff') return originalSend(message)
            sent.push(message); return late.promise
        } })
        const { shadow, host } = await open({ pinned: true, selection: snapshot('A') })
        await complete('A result')
        await act(async () => { handle.update({ selection: snapshot('B'), ...(mutation === 'replace' ? { control: true, writeback: { available: () => true, subscribe: () => () => undefined, replace: () => replacement.promise, revoke: vi.fn() } } : {}) }) })
        await complete('B result')
        await act(async () => { button(shadow, mutation === 'transfer' ? 'Open in side panel' : 'Write at cursor').click() })
        expect(shadow.querySelector('[aria-label="Back"]')).toBeNull()
        let down!: MouseEvent
        await act(async () => { down = pointer('pointerdown', shadow.querySelector('.ai-card__result')!, 1, 1, { button: 3 }) })
        expect(down.defaultPrevented).toBe(false)
        await act(async () => { handle.update({ selection: snapshot('C') }) })
        await act(async () => { if (mutation === 'transfer') late.resolve({ version: 1, type: 'ok' }); else replacement.resolve({ ok: true }) })
        expect(host.isConnected).toBe(true)
        expect(closes).toBe(0)
        await expectOriginal(shadow, 'C')
        expect(shadow.querySelector('.ai-card')?.getAttribute('data-status')).toBe('connecting')
        expect(navigation(shadow, -1).disabled).toBe(false)
    })

    it('keeps stable nav available after a content renderer error, with the last safe snapshot retained', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        try {
            const { shadow } = await open({ pinned: true, selection: snapshot('A') })
            await complete('A result')
            await act(async () => { handle.update({ selection: snapshot('B') }) })
            projectionReply = { version: 1, type: 'settings.projection', payload: { ...projection, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } } }
            await act(async () => { button(shadow, 'Stop').click() })
            await act(async () => { button(shadow, 'Retry').click() })
            rendererFault.enabled = true
            await complete('crash')
            expect(shadow.querySelector('[role="alert"]')).not.toBeNull()
            expect(navigation(shadow, -1).disabled).toBe(false)
            rendererFault.enabled = false
            await act(async () => { navigation(shadow, -1).click() })
            expect(shadow.textContent).toContain('A result')
            expect(shadow.querySelector('[role="alert"]')).toBeNull()
            expect(requests()).toBe(3)
        } finally { errors.mockRestore() }
    })

    it('pairs Shadow side-button events across the Root replacement and only consumes eligible local bracket keys', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('A result')
        await act(async () => { handle.update({ selection: snapshot('B'), control: true }) })
        await complete('B result')
        const field = shadow.querySelector('textarea')!
        const key = bracketKey
        let ignored!: KeyboardEvent, handled!: KeyboardEvent
        await act(async () => { ignored = key(field, {}); handled = key(shadow.querySelector('.ai-card__result')!, {}) })
        expect(ignored.defaultPrevented).toBe(false)
        expect(handled.defaultPrevented).toBe(true)
        await expectOriginal(shadow, 'A')
        // At the first step the key still belongs to the card: on macOS Cmd+[ would take the page back.
        await act(async () => { handled = key(shadow.querySelector('.ai-card__result')!, { ctrlKey: false, metaKey: true }) })
        expect(handled.defaultPrevented).toBe(true)
        await expectOriginal(shadow, 'A')
        let down!: MouseEvent, up!: MouseEvent, aux!: MouseEvent
        await act(async () => {
            down = pointer('pointerdown', shadow.querySelector('.ai-card__result')!, 1, 1, { button: 4 })
            up = pointer('pointerup', document.body, 1, 1, { button: 4 })
            aux = new MouseEvent('auxclick', { button: 4, bubbles: true, composed: true, cancelable: true }); document.body.dispatchEvent(aux)
        })
        expect([down.defaultPrevented, up.defaultPrevented, aux.defaultPrevented]).toEqual([true, true, true])
        await expectOriginal(shadow, 'B')
        expect(shadow.activeElement).toBe(shadow.querySelector('.ai-card__navigation'))
        expect(defaultsReads()).toBe(2)
        expect(requests()).toBe(2)
    })

    it('leaves bracket keys to the browser while the card has a single step', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('A result')
        let left!: KeyboardEvent
        await act(async () => { left = bracketKey(shadow.querySelector('.ai-card__result')!, { ctrlKey: false, metaKey: true }) })
        expect(left.defaultPrevented).toBe(false)
    })

    it('clears the entire stack and side gesture on close, and a reopened card has no back target', async () => {
        const { shadow } = await open({ pinned: true, selection: snapshot('A') })
        await complete('A result')
        await act(async () => { handle.update({ selection: snapshot('B') }) })
        await complete('B result')
        await act(async () => { pointer('pointerdown', shadow.querySelector('.ai-card__result')!, 1, 1, { button: 3 }); handle.close() })
        const release = pointer('pointerup', document.body, 1, 1, { button: 3 })
        expect(release.defaultPrevented).toBe(false)
        const next = await open({ pinned: true, selection: snapshot('C') })
        expect(next.shadow.querySelector('[aria-label="Back"]')).toBeNull()
        expect(next.shadow.querySelector('[aria-label="Forward"]')).toBeNull()
        expect(next.shadow.textContent).not.toContain('A result')
    })
})
