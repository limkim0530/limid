import type { SettingsProjectionV1, TranslationStartMessageV1 } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { preparePageSelectDom } from '../../test-utils/page-controls'
import type { RuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import type { Region } from '../ocr/image'
import { recognize, type Outcome } from '../ocr/recognize'
import type { RegionCaptureClient } from './client'
import { RegionCaptureApp, type RegionCaptureAppProps } from './RegionCaptureApp'

vi.mock('../ocr/recognize', () => ({ recognize: vi.fn() }))
// Each engine tells who reads the picture.
vi.mock('../ocr/local-engine', () => ({ localEngine: (language: string) => ({ by: language }) }))
vi.mock(import('../ocr/model-engine'), async original => ({ ...await original(), modelEngine: (_connect, { providerId, modelId }) => ({ by: `${providerId}/${modelId}` }) as never }))

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
}

const projection: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }], hasDefaultProvider: true, defaultProviderId: 'provider', defaultModelId: 'model',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'zh-Hans' },
    speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}
const image = { width: 2000, height: 1200, close: vi.fn() } as unknown as ImageBitmap

interface Call { payload: TranslationStartMessageV1['payload']; handlers: TranslationStreamHandlers; cancelled: boolean }
let root: Root, element: HTMLDivElement
let calls: Call[]
let recognitions: { region: Region; by: string; signal: AbortSignal; resolve: (outcome: Outcome) => void }[]
let client: { claim: Mock<RegionCaptureClient['claim']>; handoff: Mock<RegionCaptureClient['handoff']>; close: Mock<RegionCaptureClient['close']> }
let runtime: { getSettingsProjection: Mock<RuntimeRequestClient['getSettingsProjection']>; openOptions: Mock<RuntimeRequestClient['openOptions']> }
let writeText: Mock<(text: string) => Promise<void>>

beforeEach(() => {
    vi.resetAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, toJSON: () => ({}) })
    preparePageSelectDom()
    calls = []
    recognitions = []
    vi.mocked(recognize).mockImplementation((_image, region, engine, signal) => {
        const pending = deferred<Outcome>()
        recognitions.push({ region, by: (engine as unknown as { by: string }).by, signal, resolve: pending.resolve })
        return pending.promise
    })
    client = { claim: vi.fn<RegionCaptureClient['claim']>(), handoff: vi.fn<RegionCaptureClient['handoff']>(async () => undefined), close: vi.fn<RegionCaptureClient['close']>() }
    runtime = { getSettingsProjection: vi.fn<RuntimeRequestClient['getSettingsProjection']>(async () => projection), openOptions: vi.fn<RuntimeRequestClient['openOptions']>(async () => undefined) }
    writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined)
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => {
    await act(async () => root.unmount())
    element.remove()
    vi.restoreAllMocks()
})

const translation = {
    start(payload: TranslationStartMessageV1['payload'], handlers: TranslationStreamHandlers) {
        const call: Call = { payload, handlers, cancelled: false }
        calls.push(call)
        return { requestId: `r${calls.length}`, cancel: () => { call.cancelled = true } }
    },
    dispose: () => undefined,
}

const render = async (props: Partial<RegionCaptureAppProps> = {}): Promise<void> => {
    await act(async () => root.render(<LocaleProvider locale="en"><RegionCaptureApp mode="card" image={image} client={client} ocr={{ language: 'zh-Hans+en' }}
        runtime={runtime} translation={translation} connect={vi.fn()} writeText={writeText} {...props} /></LocaleProvider>))
}
const edit = async (text: string): Promise<void> => {
    if (!element.querySelector('textarea')) await act(async () => button('Edit original')!.click())
    await act(async () => {
        const input = element.querySelector('textarea')!
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}
const press = async (target: Element, key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    await act(async () => { target.dispatchEvent(event) })
    return event
}
const click = async (target: Element, x: number, y: number, slip = 0): Promise<void> => {
    await act(async () => { pointer(target, 'pointerdown', x, y); if (slip) pointer(target, 'pointermove', x + slip, y); pointer(target, 'pointerup', x + slip, y) })
}
const source = (): string | null | undefined => element.querySelector('div.ai-card__source-text')?.textContent
const result = (): string | null | undefined => element.querySelector('.ai-card__result')?.textContent
const PRESET = { x: 100, y: 100, width: 400, height: 200 }
const settle = () => act(async () => { for (let index = 0; index < 6; index++) await Promise.resolve() })
const canvas = (): HTMLCanvasElement => element.querySelector('canvas')!
const button = (label: string): HTMLButtonElement | undefined => [...element.querySelectorAll('button')].find((node) => node.textContent === label || node.getAttribute('aria-label') === label)
const pointer = (target: Element, type: string, x: number, y: number): void => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 })
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
    target.dispatchEvent(event)
}
const drag = async (target: Element, from: [number, number], to: [number, number]): Promise<void> => {
    await act(async () => { pointer(target, 'pointerdown', ...from); pointer(target, 'pointermove', ...to) })
    await act(async () => { pointer(target, 'pointerup', ...to) })
}
const recognized = async (index: number, outcome: Outcome): Promise<void> => {
    await act(async () => recognitions[index]!.resolve(outcome))
    await settle()
}

describe('area overlay selection', () => {
    it('draws a box on the frozen page, recognizes it, and ignores clicks and tiny drags', async () => {
        await render()
        expect(element.querySelector('.region-hint')?.textContent).toBe('Drag to select an area. Press Esc to exit.')
        await click(canvas(), 50, 50)
        expect(client.close).not.toHaveBeenCalled()
        await drag(canvas(), [50, 50], [60, 60])
        expect(recognitions).toEqual([])
        await drag(canvas(), [300, 200], [100, 100])
        expect(recognitions.map(({ region, by }) => ({ region, by }))).toEqual([{ region: { x: 200, y: 200, width: 400, height: 200 }, by: 'zh-Hans+en' }])
        expect(element.querySelector('.region-hint')).toBeNull()
        expect(element.querySelector('[role=status]')?.textContent).toBe('Recognizing…')
        expect(element.querySelectorAll('.region-handle')).toHaveLength(8)
    })

    it('moves or resizes the box, cancelling the previous recognition and translation', async () => {
        await render()
        await drag(canvas(), [100, 100], [300, 200])
        await recognized(0, { text: 'Hello world' })
        expect(calls).toHaveLength(1)
        await drag(element.querySelector('.region-move')!, [150, 150], [250, 200])
        expect(calls[0]!.cancelled).toBe(true)
        expect(recognitions[1]!.region).toEqual({ x: 400, y: 300, width: 400, height: 200 })
        await drag(element.querySelector('[data-handle="right"]')!, [500, 200], [450, 260])
        expect(recognitions[1]!.signal.aborted).toBe(true)
        expect(recognitions[2]!.region).toEqual({ x: 400, y: 300, width: 300, height: 200 })
        // A late result of an abandoned box neither shows nor translates.
        await recognized(1, { text: 'Stale' })
        expect(source()).toBeUndefined()
        expect(calls).toHaveLength(1)
    })

    it('finishes the first drag although the window loses and regains the focus under it', async () => {
        await render()
        await act(async () => {
            pointer(canvas(), 'pointerdown', 100, 100)
            for (const type of ['focus', 'blur', 'focus']) window.dispatchEvent(new Event(type))
            pointer(canvas(), 'pointermove', 300, 200)
        })
        expect(element.querySelector('.region-box')).not.toBeNull()
        await act(async () => { pointer(canvas(), 'pointerup', 300, 200) })
        expect(recognitions.map(({ region }) => region)).toEqual([{ x: 200, y: 200, width: 400, height: 200 }])
    })

    it('drops a drag whose release was never seen', async () => {
        await render()
        await act(async () => { pointer(canvas(), 'pointerdown', 100, 100); pointer(canvas(), 'pointermove', 300, 200) })
        await act(async () => {
            const event = new MouseEvent('pointermove', { bubbles: true, clientX: 400, clientY: 300, buttons: 0 })
            Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
            canvas().dispatchEvent(event)
        })
        expect(element.querySelector('.region-box')).toBeNull()
        await act(async () => { pointer(canvas(), 'pointerup', 400, 300) })
        expect(recognitions).toEqual([])
        expect(element.querySelector('.region-hint')).not.toBeNull()
    })

    it('closes on a click outside the box, but not on the box, on the card or after a real drag', async () => {
        await render({ preset: PRESET })
        await recognized(0, { text: 'Hello' })
        await click(element.querySelector('.region-move')!, 100, 80)
        await click(element.querySelector('.region-card')!, 700, 300)
        expect(client.close).not.toHaveBeenCalled()
        // A drag under the minimum size is no click: the box and its result stay.
        await drag(canvas(), [600, 400], [607, 407])
        expect(client.close).not.toHaveBeenCalled()
        expect(source()).toBe('Hello')
        await click(canvas(), 600, 400, 3)
        expect(client.close).toHaveBeenCalledOnce()
    })

    it('waits for the arrow key to be released before recognizing again', async () => {
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        expect(recognitions).toHaveLength(1)
        const move = element.querySelector('.region-move')!
        await act(async () => { move.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true })) })
        await act(async () => { move.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
        expect(recognitions[0]!.signal.aborted).toBe(true)
        expect(recognitions).toHaveLength(1)
        expect(element.querySelector('.region-card')).toBeNull()
        await act(async () => { move.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
        expect(recognitions.map(({ region }) => region)).toEqual([{ x: 100, y: 100, width: 400, height: 200 }, { x: 110, y: 101, width: 400, height: 200 }])
    })
})

describe('area overlay card', () => {
    it('translates once with the global defaults and only the recognized text', async () => {
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await recognized(0, { text: 'Hello world' })
        expect(calls.map(({ payload }) => payload)).toEqual([{ text: 'Hello world', sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'translate', providerId: 'provider', modelId: 'model' }])
        expect(source()).toBe('Hello world')
        expect(button('Stop')).toBeDefined()
        await act(async () => { calls[0]!.handlers.onStarted?.(); calls[0]!.handlers.onDelta('你好') })
        expect(result()).toBe('你好')
        expect(element.querySelector('.ai-card__direction')?.textContent).toBe('English → Simplified Chinese')
        await act(async () => calls[0]!.handlers.onCompleted({ text: '你好世界' }))
        expect(result()).toBe('你好世界')
        expect(button('Stop')).toBeUndefined()
        expect(calls).toHaveLength(1)
        // Asking again skips the cached answer.
        await act(async () => button('Translate again')!.click())
        await settle()
        expect(calls[1]!.payload).toMatchObject({ text: 'Hello world', forceRefresh: true })
    })

    it('translates this area into a picked language and forgets it for the next area', async () => {
        const target = () => element.querySelector<HTMLButtonElement>('.ai-card__target')!
        const pick = async (language: string): Promise<void> => {
            await act(async () => target().click())
            await act(async () => element.querySelector<HTMLButtonElement>(`.ai-card__menu [data-value="${language}"]`)!.click())
            await settle()
        }
        await render()
        await drag(canvas(), [100, 100], [300, 200])
        await recognized(0, { text: 'Hello world' })
        await pick('ja')
        expect(calls[0]!.cancelled).toBe(true)
        expect(calls[1]!.payload).toMatchObject({ text: 'Hello world', targetLanguage: 'ja' })
        expect(calls[1]!.payload.forceRefresh).toBeUndefined()
        await act(async () => calls[1]!.handlers.onCompleted({ text: 'こんにちは' }))
        expect(target().textContent).toBe('Japanese')
        // Escape closes the open list before anything else.
        await act(async () => target().click())
        expect((await press(document.activeElement!, 'Escape')).defaultPrevented).toBe(true)
        expect(element.querySelector('.ai-card__menu')).toBeNull()
        expect(document.activeElement).toBe(target())
        // The edited original keeps the choice; while it is being edited, the languages cannot change.
        await edit('Hello there')
        expect(target().disabled).toBe(true)
        await act(async () => button('Translate')!.click())
        await settle()
        expect(calls[2]!.payload).toMatchObject({ text: 'Hello there', targetLanguage: 'ja' })
        await pick('auto')
        expect(calls[3]!.payload).toMatchObject({ targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' } })
        await act(async () => calls[3]!.handlers.onCompleted({ text: '你好' }))
        await drag(element.querySelector('.region-move')!, [150, 150], [250, 200])
        await recognized(1, { text: 'Next area' })
        expect(calls[4]!.payload).toMatchObject({ text: 'Next area', targetLanguage: 'zh-Hans' })
    })

    it('hands a picked language to the side panel', async () => {
        await render({ preset: PRESET })
        await recognized(0, { text: 'Hello world' })
        await act(async () => calls[0]!.handlers.onCompleted({ text: '你好' }))
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__target')!.click())
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__menu [data-value="ja"]')!.click())
        await settle()
        await act(async () => calls[1]!.handlers.onCompleted({ text: 'こんにちは' }))
        await act(async () => button('Open in side panel')!.click())
        expect(client.handoff.mock.calls.at(-1)?.[0]).toMatchObject({ text: 'Hello world', targetLanguage: 'ja', result: 'こんにちは' })
    })

    it('edits the original in place and translates it only on request', async () => {
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await recognized(0, { text: 'Helo world' })
        await act(async () => calls[0]!.handlers.onCompleted({ text: '你好' }))
        await edit('Hello world')
        expect(document.activeElement).toBe(element.querySelector('textarea'))
        await act(async () => button('Translate')!.click())
        await settle()
        expect(calls.map(({ payload }) => payload)).toEqual([expect.objectContaining({ text: 'Helo world' }), expect.objectContaining({ text: 'Hello world' })])
        expect(calls[1]!.payload.forceRefresh).toBeUndefined()
        expect(source()).toBe('Hello world')
        expect(document.activeElement).toBe(button('Edit original'))
        await act(async () => button('Stop')!.click())
        expect(calls[1]!.cancelled).toBe(true)
        expect(element.querySelector('.region-card')?.textContent).toContain('Stopped.')
        expect(button('Retry')).toBeDefined()
        // The keyboard submits too; an empty text does not.
        await edit('  ')
        expect(button('Translate')!.disabled).toBe(true)
        await press(element.querySelector('textarea')!, 'Enter', { ctrlKey: true })
        expect(calls).toHaveLength(2)
        await edit('Third')
        await press(element.querySelector('textarea')!, 'Enter', { metaKey: true })
        await settle()
        expect(calls[2]!.payload.text).toBe('Third')
    })

    it('restores the original on Cancel or Esc, and only then lets Esc through to close', async () => {
        const outside = vi.fn()
        window.addEventListener('keydown', outside)
        await render({ preset: PRESET })
        await recognized(0, { text: 'Hello' })
        await edit('Changed')
        await act(async () => button('Cancel')!.click())
        expect(source()).toBe('Hello')
        await edit('Changed again')
        const composing = await press(element.querySelector('textarea')!, 'Escape', { isComposing: true })
        expect(composing.defaultPrevented).toBe(false)
        expect(element.querySelector('textarea')?.value).toBe('Changed again')
        outside.mockClear()
        await press(element.querySelector('textarea')!, 'Escape')
        expect(source()).toBe('Hello')
        expect(outside).not.toHaveBeenCalled()
        await press(button('Edit original')!, 'Escape')
        expect(outside).toHaveBeenCalledOnce()
        expect(calls).toHaveLength(1)
        window.removeEventListener('keydown', outside)
    })

    it('recognizes in the configured language', async () => {
        await render({ preset: PRESET, ocr: { language: 'en' } })
        expect(recognitions.map(({ by }) => by)).toEqual(['en'])
    })

    it('stops before the request was sent', async () => {
        const settings = deferred<SettingsProjectionV1>()
        runtime.getSettingsProjection.mockReturnValueOnce(settings.promise)
        await render({ preset: PRESET })
        await recognized(0, { text: 'Hello' })
        expect(result()).toBe('Waiting for your provider…')
        await act(async () => button('Stop')!.click())
        await act(async () => settings.resolve(projection))
        await settle()
        expect(calls).toEqual([])
        expect(element.querySelector('.region-card')?.textContent).toContain('Stopped.')
        await act(async () => button('Retry')!.click())
        await settle()
        expect(calls).toHaveLength(1)
    })

    it('explains empty, failed and timed-out recognition', async () => {
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await recognized(0, 'empty')
        expect(element.querySelector('.region-card [role=status]')?.textContent).toBe('No text found. Adjust the area and try again.')
        await drag(element.querySelector('.region-move')!, [100, 100], [110, 100])
        await recognized(1, 'timeout')
        expect(element.querySelector('.region-card [role=status]')?.textContent).toBe('Timed out. Try a smaller area.')
        await drag(element.querySelector('.region-move')!, [100, 100], [110, 100])
        await recognized(2, 'failed')
        expect(element.querySelector('.region-card [role=status]')?.textContent).toBe('Recognition failed. Adjust the area and retry.')
        expect(calls).toEqual([])
    })

    it('asks for a provider instead of translating', async () => {
        runtime.getSettingsProjection.mockResolvedValue({ ...projection, hasDefaultProvider: false, defaultProviderId: undefined, defaultModelId: undefined })
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await recognized(0, { text: 'Hello' })
        expect(calls).toEqual([])
        expect(element.querySelector('[role=alert]')?.textContent).toContain('No translation provider is configured yet.')
        await act(async () => button('Open settings')!.click())
        expect(runtime.openOptions).toHaveBeenCalledOnce()
        // Once a provider exists, the same text can be translated from here.
        runtime.getSettingsProjection.mockResolvedValue(projection)
        await act(async () => button('Retry')!.click())
        await settle()
        expect(calls).toHaveLength(1)
        expect(element.querySelector('[role=alert]')).toBeNull()
    })

    it('follows the site: names its model, and sends nothing once that model was deleted', async () => {
        const chosen: SettingsProjectionV1 = { ...projection, defaultProviderId: 'p2', defaultProviderName: 'Second provider', defaultModelId: 'large-model', pageModel: 'set', translation: { ...projection.translation, targetLanguage: 'ja' } }
        const note = () => element.querySelector('.ai-card__site-model')?.textContent
        runtime.getSettingsProjection.mockResolvedValue(chosen)
        await render({ preset: PRESET })
        await recognized(0, { text: 'Hello' })
        expect(calls[0]!.payload).toMatchObject({ text: 'Hello', providerId: 'p2', modelId: 'large-model', targetLanguage: 'ja' })
        expect(note()).toBe('Site model: Second provider · large-model')
        expect(element.querySelector('.ai-card__body')?.lastElementChild?.className).toContain('ai-card__site-model')
        runtime.getSettingsProjection.mockResolvedValue({ ...chosen, defaultProviderName: undefined, pageModel: 'missing' })
        await edit('Goodbye')
        await act(async () => button('Translate')!.click())
        await settle()
        expect(calls).toHaveLength(1)
        expect(note()).toBeUndefined()
        expect(source()).toBe('Goodbye')
        expect(element.querySelector('[role=alert]')?.textContent).toContain('The provider or model chosen for this site no longer exists')
        expect(button('Open settings')).toBeDefined()
        // The deleted target goes along: the side panel says what it uses instead.
        await act(async () => button('Open in side panel')!.click())
        expect(client.handoff.mock.calls.at(-1)?.[0]).toMatchObject({ text: 'Goodbye', result: '', status: 'idle', providerId: 'p2', modelId: 'large-model', targetLanguage: 'ja' })
    })

    it('copies the text and the translation', async () => {
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await recognized(0, { text: 'Hello' })
        expect(button('Copy translation')).toBeUndefined()
        await act(async () => calls[0]!.handlers.onCompleted({ text: '你好' }))
        await act(async () => button('Copy original')!.click())
        expect(button('Copied')).toBeDefined()
        writeText.mockRejectedValueOnce(new Error('denied'))
        await act(async () => button('Copy translation')!.click())
        expect(writeText.mock.calls).toEqual([['Hello'], ['你好']])
        expect(button('Copied')).toBeUndefined()
        expect(element.querySelector('.ai-card__feedback')?.textContent).toBe('Copy was unavailable. Select the text to copy it manually.')
    })

    it('opens the result in the side panel inside the click, then closes', async () => {
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await recognized(0, { text: 'Hello' })
        await act(async () => calls[0]!.handlers.onCompleted({ text: '你好' }))
        await act(async () => {
            button('Open in side panel')!.click()
            expect(client.handoff).toHaveBeenCalledOnce()
        })
        expect(client.handoff).toHaveBeenCalledWith({ text: 'Hello', sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'provider', modelId: 'model', actionId: 'translate',
            result: '你好', outputRenderingFormat: 'inherit', resultTruncated: false, status: 'completed' }, true)
        expect(client.close).toHaveBeenCalledOnce()
    })

    it('hands over an edited text without the stale translation and keeps the card when the panel fails', async () => {
        client.handoff.mockRejectedValueOnce({ error: { code: 'UNKNOWN', message: 'x', retryable: true, reason: 'panel-open-failed' } })
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await recognized(0, { text: 'Hello' })
        await act(async () => calls[0]!.handlers.onCompleted({ text: '你好' }))
        await edit('Hello there')
        await act(async () => button('Open in side panel')!.click())
        await settle()
        expect(client.handoff).toHaveBeenCalledWith({ text: 'Hello there', sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'provider', modelId: 'model', actionId: 'translate',
            result: '', outputRenderingFormat: 'inherit', status: 'idle' }, true)
        expect(client.close).not.toHaveBeenCalled()
        expect(element.querySelector('[role=alert]')?.textContent).toContain('Could not open the side panel.')
    })

    it('closes from the card', async () => {
        await render({ preset: { x: 100, y: 100, width: 400, height: 200 } })
        await act(async () => button('Close')!.click())
        expect(client.close).toHaveBeenCalledOnce()
    })

    it('reads another box on the same frozen page until it closes', async () => {
        await render({ preset: PRESET })
        await recognized(0, { text: 'Hello' })
        await drag(canvas(), [500, 300], [700, 400])
        expect(calls[0]!.cancelled).toBe(true)
        await recognized(1, { text: 'Second' })
        expect(source()).toBe('Second')
        expect(client.close).not.toHaveBeenCalled()
        await click(canvas(), 900, 550)
        expect(client.close).toHaveBeenCalledOnce()
    })
})

describe('recognition by a model', () => {
    const model = { providerId: 'p1', modelId: 'vision-model', providerName: 'Vision provider' }
    const local = { language: 'zh-Hans+en' as const, model }
    const byModel = { ...local, useModel: true as const }
    const readers = () => recognitions.map(({ by }) => by)
    const buttons = () => [...element.querySelectorAll('.region-card button, .region-status button')].map(node => node.getAttribute('aria-label') ?? node.textContent)
    const status = () => element.querySelector('[role=status]')?.textContent
    const press = async (label: string): Promise<void> => { await act(async () => button(label)!.click()) }
    const moveBox = () => drag(element.querySelector('.region-move')!, [150, 150], [160, 150])
    const boxed = () => drag(canvas(), [100, 100], [300, 200])

    it.each(['empty', 'failed', 'timeout'] as const)('never offers the model while this device recognizes, even when the reading was %s', async outcome => {
        await render({ ocr: local })
        expect(element.querySelector('.region-hint')?.textContent).toBe('Drag to select an area. Press Esc to exit.')
        await boxed()
        expect(status()).toBe('Recognizing…')
        await recognized(0, outcome)
        expect(buttons()).toEqual(['Close'])
        await moveBox()
        await recognized(1, { text: 'Hello' })
        expect(buttons()).toEqual(['Target language · Simplified Chinese', 'Open in side panel', 'Close', 'Copy original', 'Edit original', 'Stop'])
        expect(element.querySelector('.ai-card__site-model')).toBeNull()
        expect(readers()).toEqual(['zh-Hans+en', 'zh-Hans+en'])
    })

    it('names the model above the original and on a repeated request', async () => {
        await render({ preset: PRESET, ocr: byModel })
        expect(status()).toBe('Recognizing with Vision provider · vision-model…')
        await recognized(0, { text: 'Hello' })
        const note = element.querySelector('.ai-card__body')!.firstElementChild!
        expect(note.textContent).toBe('Recognition model: Vision provider · vision-model')
        expect(note.nextElementSibling?.className).toBe('ai-card__controls')
        await moveBox()
        expect(button('Recognize again')!.title).toBe('Recognition model: Vision provider · vision-model')
        await press('Recognize again')
        expect(document.activeElement).toBe(element.querySelector('.region-move'))
        expect(readers()).toEqual(['p1/vision-model', 'p1/vision-model'])
    })

    it('names the model before the first box, sends each new box once and an adjusted one only on request', async () => {
        await render({ ocr: byModel })
        expect([...element.querySelector('.region-hint')!.childNodes].map(node => node.textContent)).toEqual(['Drag to select an area. Press Esc to exit.', 'Recognition model: Vision provider · vision-model'])
        await boxed()
        await recognized(0, { text: 'First' })
        await edit('Unfinished edit')
        await moveBox()
        expect(calls[0]!.cancelled).toBe(true)
        expect(status()).toBe('The area was adjusted')
        expect(source()).toBeUndefined()
        await drag(element.querySelector('[data-handle="right"]')!, [310, 150], [350, 150])
        const move = element.querySelector('.region-move')!
        await act(async () => { move.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
        await act(async () => { move.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
        expect(readers()).toEqual(['p1/vision-model'])
        await press('Recognize again')
        expect(recognitions[1]).toMatchObject({ by: 'p1/vision-model', region: { x: 221, y: 200, width: 480, height: 200 } })
        await recognized(1, { text: 'Second' })
        await moveBox()
        expect(buttons()).toEqual(['Close', 'Recognize again'])
        await boxed()
        expect(readers()).toEqual(['p1/vision-model', 'p1/vision-model', 'p1/vision-model'])
    })

    it('cancels a running request when the box moves and drops its late text', async () => {
        await render({ preset: PRESET, ocr: byModel })
        await moveBox()
        expect(recognitions[0]!.signal.aborted).toBe(true)
        await recognized(0, { text: 'Late' })
        expect(status()).toBe('The area was adjusted')
        expect(calls).toEqual([])
    })

    it('explains a refusal and falls back to nothing by itself', async () => {
        await render({ preset: PRESET, ocr: byModel })
        await recognized(0, { error: { code: 'CONFIG_INVALID', message: 'x', retryable: false, reason: 'image-rejected' } })
        expect(element.querySelector('[role=alert]')?.textContent).toContain('This model may not read images.')
        expect(recognitions).toHaveLength(1)
        await press('Open settings')
        expect(runtime.openOptions).toHaveBeenCalledOnce()
        await press('Retry')
        await recognized(1, { error: { code: 'NETWORK_FAILED', message: 'x', retryable: true } })
        expect(button('Open settings')).toBeUndefined()
        expect(buttons()).toEqual(['Close', 'Retry'])
        expect(readers()).toEqual(['p1/vision-model', 'p1/vision-model'])
    })

    it.each(['image-too-large', 'recognition-model-changed'])('does not offer the same request again after %s', async reason => {
        await render({ preset: PRESET, ocr: byModel })
        await recognized(0, { error: { code: 'UNKNOWN', message: 'x', retryable: false, reason } })
        expect(buttons()).toEqual(['Close'])
    })

    it('sends nothing to a deleted model, and does not read on this device instead', async () => {
        await render({ ocr: { ...byModel, model: { ...model, providerName: '', missing: true } } })
        expect(element.querySelector('.region-hint')?.textContent).toBe('Drag to select an area. Press Esc to exit.')
        await boxed()
        expect(recognitions).toEqual([])
        expect(element.querySelector('[role=alert]')?.textContent).toContain('The recognition model no longer exists.')
        expect(buttons()).toEqual(['Close', 'Open settings'])
    })

    it('says when the model stopped at its output limit', async () => {
        await render({ preset: PRESET, ocr: byModel })
        await recognized(0, { text: 'Hello', truncated: true })
        expect(element.querySelector('.ai-card__site-model')?.textContent).toBe('Recognition model: Vision provider · vision-model. The text may be incomplete.')
    })

    it('works the same for the side panel, then closes', async () => {
        await render({ mode: 'workbench', ocr: byModel })
        await boxed()
        expect(element.querySelector('.region-status')?.textContent).toBe('Recognizing with Vision provider · vision-model…')
        await recognized(0, 'empty')
        await press('Retry')
        await moveBox()
        expect(element.querySelector('.region-status')?.textContent).toContain('The area was adjusted')
        expect(buttons()).toEqual(['Recognize again'])
        await press('Recognize again')
        await recognized(2, { text: 'Hello' })
        expect(client.handoff.mock.lastCall![0].text).toBe('Hello')
        expect(client.close).toHaveBeenCalledOnce()
        expect(readers()).toEqual(['p1/vision-model', 'p1/vision-model', 'p1/vision-model'])
        expect(calls).toEqual([])
    })
})

describe('area overlay started from the side panel', () => {
    it('shows only a status line, hands the text to the workbench without translating, then closes', async () => {
        await render({ mode: 'workbench' })
        await drag(canvas(), [100, 100], [300, 200])
        expect(element.querySelector('.region-status[role=status]')?.textContent).toBe('Recognizing…')
        expect(element.querySelector('.region-card')).toBeNull()
        await recognized(0, { text: 'Panel text' })
        expect(calls).toEqual([])
        expect(client.handoff).toHaveBeenCalledExactlyOnceWith({ text: 'Panel text', sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }, false)
        expect(client.close).toHaveBeenCalledOnce()
        expect(element.querySelector('.region-card, .region-status')).toBeNull()
    })

    it.each(['set', 'missing'] as const)('hands the site languages and its %s model to the workbench, and only then', async (pageModel) => {
        runtime.getSettingsProjection.mockResolvedValue({ ...projection, defaultProviderId: 'p2', defaultModelId: 'large-model', pageModel, translation: { ...projection.translation, targetLanguage: 'ja' } })
        await render({ mode: 'workbench', preset: PRESET })
        await recognized(0, { text: 'Hello' })
        expect(client.handoff.mock.calls[0]?.[0]).toMatchObject({ text: 'Hello', targetLanguage: 'ja', providerId: 'p2', modelId: 'large-model', status: 'idle' })
        runtime.getSettingsProjection.mockResolvedValue(projection)
        await drag(canvas(), [100, 100], [300, 200])
        await recognized(1, { text: 'Second' })
        expect(client.handoff.mock.calls[1]?.[0]).not.toHaveProperty('providerId')
        expect(calls).toEqual([])
    })

    it('stays open with a hint when nothing was recognized or the handoff failed', async () => {
        runtime.getSettingsProjection.mockRejectedValue(new Error('settings'))
        client.handoff.mockRejectedValueOnce(new Error('raw'))
        await render({ mode: 'workbench' })
        await drag(canvas(), [100, 100], [300, 200])
        await recognized(0, 'empty')
        expect(element.querySelector('.region-status')?.textContent).toBe('No text found. Adjust the area and try again.')
        await drag(element.querySelector('.region-move')!, [150, 150], [160, 150])
        await recognized(1, { text: 'Text' })
        // Without settings the workbench defaults apply; the failure keeps the overlay open.
        expect(client.handoff).toHaveBeenCalledExactlyOnceWith({ text: 'Text', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }, false)
        expect(client.close).not.toHaveBeenCalled()
        expect(element.querySelector('[role=alert]')?.textContent).toContain('Could not transfer this task.')
    })
})
