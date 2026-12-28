import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ImageReader } from './ImageReader'
import { decode } from './image'
import { recognize, type Outcome } from './recognize'
import type { OcrView } from './use-image-reader'
import { LocaleProvider } from '../../i18n/react'
import { choosePageControl, preparePageSelectDom } from '../../test-utils/page-controls'

vi.mock(import('./image'), async original => ({ ...await original(), decode: vi.fn() }))
vi.mock('./recognize', () => ({ recognize: vi.fn() }))
// Each engine tells who reads the picture.
vi.mock('./local-engine', () => ({ localEngine: (language: string) => language }))
vi.mock(import('./model-engine'), async original => ({ ...await original(), modelEngine: (_connect, { providerId, modelId }) => `${providerId}/${modelId}` as never }))
function deferred<T>() {
    let resolve!: (value: T) => void, reject!: (error: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
const bitmap = (width = 100) => ({ width, height: 60, close: vi.fn() })
const file = new File(['image'], 'input.png', { type: 'image/png' })
const accept = vi.fn(), openOptions = vi.fn()
let root: Root, element: HTMLDivElement
beforeEach(() => {
    vi.resetAllMocks()
    preparePageSelectDom()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks() })
const render = async (zh = false, ocr: OcrView = { language: 'zh-Hans+en' }) => { await act(async () => root.render(<LocaleProvider locale={zh ? 'zh-CN' : 'en'}><ImageReader ocr={ocr} connect={vi.fn()} openOptions={openOptions} accept={accept} /></LocaleProvider>)) }
const button = (label: string) => [...element.querySelectorAll('button')].find(node => node.textContent === label)!
const click = async (label: string) => { await act(async () => button(label).click()) }
const choose = async (files = [file]) => { await act(async () => {
    const input = element.querySelector('input[type=file]')!
    Object.defineProperty(input, 'files', { configurable: true, value: files }); input.dispatchEvent(new Event('change', { bubbles: true }))
}) }
const edit = async (text: string) => { await act(async () => {
    const input = element.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
}) }
const key = async (value: string, shiftKey = false, corner = 'bottom-right') => { await act(async () => {
    element.querySelector(`[data-corner="${corner}"]`)!.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }))
}) }
const pick = async (label: string, value: string) => { await act(async () => {
    choosePageControl(element.querySelector(`[role="combobox"][aria-label="${label}"]`)!, value)
}) }
const language = (value: string) => pick('Recognition language', value)

it('starts with the configured recognition language', async () => {
    vi.mocked(decode).mockResolvedValue(bitmap())
    vi.mocked(recognize).mockResolvedValue({ text: 'Hello' })
    await render(false, { language: 'en' })
    await choose()
    await click('Recognize text')
    expect(vi.mocked(recognize).mock.calls[0]![2]).toBe('en')
})

it('selects the whole image by default and shows only the current content state', async () => {
    vi.mocked(decode).mockResolvedValue(bitmap())
    vi.mocked(recognize).mockResolvedValue({ text: '中文\nHello' })
    await render()
    expect(document.activeElement).toBe(element.querySelector('.ocr-import'))
    expect(element.querySelector('.ocr-shortcut kbd')?.textContent).toBe('Ctrl/Cmd + V')
    await choose()
    expect(element.querySelector('.ocr-import')).toBeNull()
    expect(button('Recognize text').disabled).toBe(false)
    expect(element.querySelector('input[type=number]')).toBeNull()
    await click('Recognize text')
    expect(recognize).toHaveBeenCalledExactlyOnceWith(expect.anything(), { x: 0, y: 0, width: 100, height: 60 }, 'zh-Hans+en', expect.any(AbortSignal))
    expect(document.activeElement).toBe(element.querySelector('textarea'))
    expect(element.querySelector('select')).toBeNull()
    expect(element.querySelector<HTMLDetailsElement>('.ocr-original')?.open).toBe(false)
    await click('Use as source'); await click('Use as source')
    expect(accept).toHaveBeenCalledExactlyOnceWith('中文\nHello')
})

it.each(['success', 'failure'])('ignores an old image %s after replacement and releases the old pixels', async outcome => {
    const old = deferred<ImageBitmap>(), previous = bitmap(), current = bitmap(200)
    vi.mocked(decode).mockReturnValueOnce(old.promise).mockResolvedValueOnce(current)
    await render(); await choose(); await choose()
    expect(vi.mocked(decode).mock.calls[0]![1].aborted).toBe(true)
    await act(async () => { if (outcome === 'success') old.resolve(previous); else old.reject(Error('obsolete')) })
    expect(previous.close).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0)
    expect(element.querySelector('canvas')?.width).toBe(200)
    expect(element.querySelector('[role=status]')).toBeNull()
    await act(async () => root.render(null))
    expect(current.close).toHaveBeenCalledOnce()
})

it('releases pixels decoded after the reader has closed', async () => {
    const pending = deferred<ImageBitmap>(), image = bitmap()
    vi.mocked(decode).mockReturnValueOnce(pending.promise)
    await render(); await choose(); await act(async () => root.render(null))
    expect(vi.mocked(decode).mock.calls[0]![1].aborted).toBe(true)
    await act(async () => pending.resolve(image))
    expect(image.close).toHaveBeenCalledOnce()
    expect(accept).not.toHaveBeenCalled()
})

it.each(['stop', 'replace', 'close'])('rejects recognition success and failure after %s', async action => {
    for (const terminal of ['success', 'failure']) {
        const old = deferred<Outcome>()
        vi.mocked(decode).mockResolvedValue(bitmap())
        vi.mocked(recognize).mockReturnValueOnce(old.promise).mockResolvedValue({ text: 'Current text' })
        await render(); await choose(); await click('Recognize text')
        const signal = vi.mocked(recognize).mock.calls.at(-1)![3]
        expect(signal.aborted).toBe(false)
        expect(button('Change image').disabled).toBe(true)
        if (action === 'close') await act(async () => root.render(null))
        else { await click('Stop recognition'); if (action === 'replace') await choose() }
        expect(signal.aborted).toBe(true)
        if (action !== 'close') await click('Recognize text')
        await act(async () => { old.resolve(terminal === 'success' ? { text: 'Obsolete text' } : 'failed') })
        expect(element.querySelector('textarea')?.value).toBe(action === 'close' ? undefined : 'Current text')
        expect(element.querySelector('[role=status]')).toBeNull()
        expect(accept).not.toHaveBeenCalled()
        await act(async () => root.render(null))
    }
})

it('claims same-tick recognition clicks once', async () => {
    vi.mocked(decode).mockResolvedValue(bitmap())
    const held = deferred<Outcome>(); vi.mocked(recognize).mockReturnValue(held.promise)
    await render(); await choose()
    await act(async () => { button('Recognize text').click(); button('Recognize text').click() })
    expect(recognize).toHaveBeenCalledOnce()
    await click('Stop recognition'); await act(async () => held.resolve({ text: 'Late' }))
})

it('keeps corrections through return, cancelled changes, failed replacement and chooser cancellation', async () => {
    const image = bitmap()
    vi.mocked(decode).mockResolvedValueOnce(image).mockRejectedValueOnce(Error('bad image'))
    vi.mocked(recognize).mockResolvedValue({ text: 'Recognized text' })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await render(); await choose(); await click('Recognize text'); await edit('Corrected text')
    await choose([])
    await render(true); await render()
    expect(element.querySelector('textarea')?.value).toBe('Corrected text')
    await click('Back to selection'); await key('ArrowRight')
    expect(confirm).not.toHaveBeenCalled()
    await key('ArrowUp')
    expect(confirm).toHaveBeenCalledOnce()
    await language('en')
    expect(confirm).toHaveBeenCalledTimes(2)
    await click('Continue review')
    expect(element.querySelector('textarea')?.value).toBe('Corrected text')
    await choose()
    expect(element.querySelector('textarea')?.value).toBe('Corrected text')
    expect(element.querySelector('[role=status]')?.textContent).toContain('Choose one intact PNG')
    expect(image.close).not.toHaveBeenCalled()
    expect(confirm).toHaveBeenCalledTimes(2)
    await click('Back to selection')
    confirm.mockReturnValue(true)
    await language('en'); await click('Recognize text')
    expect(vi.mocked(recognize).mock.calls.at(-1)?.[2]).toBe('en')
})

it('uses current corrections when a held decode finishes and releases a rejected replacement', async () => {
    const next = deferred<ImageBitmap>(), replacement = bitmap(200)
    vi.mocked(decode).mockResolvedValueOnce(bitmap()).mockReturnValueOnce(next.promise)
    vi.mocked(recognize).mockResolvedValue({ text: 'Recognized text' })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await render(); await choose(); await click('Recognize text'); await choose(); await edit('Edited during decode')
    await act(async () => next.resolve(replacement))
    expect(confirm).toHaveBeenCalledOnce()
    expect(element.querySelector('textarea')?.value).toBe('Edited during decode')
    expect(replacement.close).toHaveBeenCalledOnce()
})

it('supports natural pixel keyboard selection and keeps text after a no-change return', async () => {
    vi.mocked(decode).mockResolvedValue(bitmap())
    vi.mocked(recognize).mockResolvedValue({ text: 'Recognized text' })
    await render(); await choose(); await key('ArrowLeft'); await key('ArrowRight', false, 'top-left'); await key('ArrowUp')
    await click('Recognize text')
    expect(vi.mocked(recognize).mock.calls[0]?.[1]).toEqual({ x: 1, y: 0, width: 98, height: 59 })
    await click('Back to selection'); await click('Continue review')
    expect(recognize).toHaveBeenCalledOnce()
    expect(element.querySelector('textarea')?.value).toBe('Recognized text')
})

it('returns to the importer for a replacement and cancels it without losing pixels or corrections', async () => {
    const original = bitmap(), replacement = deferred<ImageBitmap>(), next = bitmap(200)
    vi.mocked(decode).mockResolvedValueOnce(original).mockReturnValueOnce(replacement.promise)
    vi.mocked(recognize).mockResolvedValue({ text: 'Original recognition' })
    await render(); await choose(); await click('Recognize text'); await edit('Retained corrections')
    await click('Back to selection'); await click('Change image')
    expect(document.activeElement).toBe(element.querySelector('.ocr-import'))
    expect(element.querySelector('canvas')).toBeNull()
    await choose(); await click('Cancel change')
    expect(vi.mocked(decode).mock.calls[1]![1].aborted).toBe(true)
    await act(async () => replacement.resolve(next))
    expect(next.close).toHaveBeenCalledOnce()
    expect(original.close).not.toHaveBeenCalled()
    await click('Continue review')
    expect(element.querySelector('textarea')?.value).toBe('Retained corrections')
})

it('disables whitespace and oversized corrections, counts Unicode code points and rejects IME submission', async () => {
    vi.mocked(decode).mockResolvedValue(bitmap())
    vi.mocked(recognize).mockResolvedValue({ text: '中文\nHello' })
    await render(); await choose(); await click('Recognize text')
    await edit(' \n'); expect(button('Use as source').disabled).toBe(true)
    await edit('😀'.repeat(20_001)); expect(button('Use as source').disabled).toBe(true)
    expect(element.querySelector('.over-limit')?.textContent).toBe('20,001 / 20,000')
    await edit('😀中文')
    const field = element.querySelector('textarea')!
    await act(async () => field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
    await click('Use as source'); expect(accept).not.toHaveBeenCalled()
    await act(async () => field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
    await click('Use as source'); expect(accept).toHaveBeenCalledExactlyOnceWith('😀中文')
})

describe('recognition by a model', () => {
    const model = { providerId: 'p1', modelId: 'vision-model', providerName: 'Vision provider' }
    const readers = () => vi.mocked(recognize).mock.calls.map(call => call[2] as unknown as string)
    const place = () => element.querySelector('.ocr-local')?.textContent
    const RECEIVER = 'Recognition model: Vision provider · vision-model'
    beforeEach(() => { vi.mocked(decode).mockResolvedValue(bitmap()) })

    it('starts with the configured method, says where the picture goes and sends it only on request', async () => {
        const held = deferred<Outcome>()
        vi.mocked(recognize).mockReturnValueOnce(held.promise)
        await render(false, { language: 'zh-Hans+en', model, useModel: true })
        expect(place()).toBe(RECEIVER)
        await choose()
        expect(place()).toBe(RECEIVER)
        expect(element.querySelector('[aria-label="Recognition language"]')).toBeNull()
        expect(recognize).not.toHaveBeenCalled()
        await click('Recognize text')
        expect(element.querySelector('.ocr-footer [role=status]')?.textContent).toBe('Recognizing with Vision provider · vision-model…')
        await act(async () => held.resolve({ text: 'Read by model' }))
        expect(element.querySelector('textarea')?.value).toBe('Read by model')
        expect(readers()).toEqual(['p1/vision-model'])
    })

    it('says when the model stopped early, for that text only', async () => {
        vi.mocked(recognize).mockResolvedValueOnce({ text: 'First half', truncated: true }).mockResolvedValue({ text: 'All of it' })
        await render(false, { language: 'zh-Hans+en', model, useModel: true })
        await choose(); await click('Recognize text')
        const hint = () => element.querySelector('.ocr-review-meta p')?.textContent
        expect(hint()).toBe('The text may be incomplete. Compare it with the image.')
        await click('Back to selection'); await click('Recognize text')
        expect(hint()).toBe('Check spelling and line breaks')
    })

    it('offers the model for this image, drops the old text and asks before losing corrections', async () => {
        vi.mocked(recognize).mockResolvedValue({ text: 'He1lo' })
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
        await render(false, { language: 'zh-Hans+en', model })
        expect(place()).toBe('Images stay on this device')
        await choose(); await click('Recognize text'); await edit('Hello'); await click('Back to selection')
        await pick('Recognition method', 'model')
        expect(confirm).toHaveBeenCalledOnce()
        expect(button('Continue review')).toBeDefined()
        confirm.mockReturnValue(true)
        await pick('Recognition method', 'model')
        expect(button('Continue review')).toBeUndefined()
        await click('Recognize text')
        expect(readers()).toEqual(['zh-Hans+en', 'p1/vision-model'])
    })

    it('explains a refusal, then retries or reads on this device', async () => {
        vi.mocked(recognize).mockResolvedValueOnce({ error: { code: 'CONFIG_INVALID', message: 'x', retryable: false, reason: 'image-rejected' } })
            .mockResolvedValueOnce({ error: { code: 'NETWORK_FAILED', message: 'x', retryable: true } }).mockResolvedValue({ text: 'Local' })
        await render(false, { language: 'zh-Hans+en', model, useModel: true })
        await choose(); await click('Recognize text')
        expect(element.querySelector('.ocr-notice')?.textContent).toContain('This model may not read images.')
        await click('Open settings')
        expect(openOptions).toHaveBeenCalledOnce()
        await click('Recognize text')
        expect(button('Open settings')).toBeUndefined()
        await pick('Recognition method', 'local'); await click('Recognize text')
        expect(readers()).toEqual(['p1/vision-model', 'p1/vision-model', 'zh-Hans+en'])
        expect(element.querySelector('textarea')?.value).toBe('Local')
    })

    it('sends nothing to a deleted model and follows a model removed while it is open', async () => {
        vi.mocked(recognize).mockResolvedValue({ text: 'Local' })
        await render(false, { language: 'en', model: { ...model, providerName: '', missing: true }, useModel: true })
        await choose(); await click('Recognize text')
        expect(recognize).not.toHaveBeenCalled()
        expect(element.querySelector('.ocr-notice')?.textContent).toContain('The recognition model no longer exists.')
        await render(false, { language: 'en' })
        expect(element.querySelector('[aria-label="Recognition method"]')).toBeNull()
        await click('Recognize text')
        expect(readers()).toEqual(['en'])
    })
})

it('moves the whole selection by keyboard and by dragging inside it', async () => {
    vi.mocked(decode).mockResolvedValue(bitmap())
    vi.mocked(recognize).mockResolvedValue({ text: 'Moved' })
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 200, height: 120, right: 200, bottom: 120, toJSON: () => ({}) })
    vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementation(() => undefined)
    vi.spyOn(HTMLElement.prototype, 'hasPointerCapture').mockReturnValue(false)
    const pointer = (target: Element, type: string, x: number, y: number) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
        Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
        target.dispatchEvent(event)
    }
    await render(); await choose(); await key('ArrowLeft', true); await key('ArrowUp', true)
    const move = element.querySelector<HTMLButtonElement>('.ocr-move')!
    expect(move.getAttribute('aria-label')).toBe('Move the selected area')
    await act(async () => { move.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    await act(async () => { pointer(move, 'pointerdown', 10, 10); pointer(move, 'pointermove', 15, 20) })
    expect(element.querySelector<HTMLElement>('.ocr-move')!.style.left).toBe('4%')
    await act(async () => { pointer(move, 'pointerup', 20, 30) })
    await click('Recognize text')
    expect(vi.mocked(recognize).mock.calls[0]?.[1]).toEqual({ x: 6, y: 10, width: 90, height: 50 })
})
