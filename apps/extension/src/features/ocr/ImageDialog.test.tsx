import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ImageDialog } from '../../../entrypoints/sidepanel/ImageDialog'
import { loadImageReader } from '../../../entrypoints/sidepanel/load-image-reader'
import type { ImageReader } from './ImageReader'

vi.mock('../../../entrypoints/sidepanel/load-image-reader', () => ({ loadImageReader: vi.fn() }))
function deferred<T>() {
    let resolve!: (value: T) => void, reject!: (error: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
let root: Root, element: HTMLDivElement, outside: HTMLInputElement
const cancel = vi.fn()
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    // jsdom has no modal implementation; Chromium tests exercise native dialog focus and Escape.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
        configurable: true, value(this: HTMLDialogElement) { this.open = true },
    })
    element = document.createElement('div'); outside = document.createElement('input')
    document.body.append(element, outside)
    root = createRoot(element)
})
afterEach(async () => {
    await act(async () => root.unmount())
    element.remove(); outside.remove(); vi.restoreAllMocks()
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
})
const render = async () => { await act(async () => root.render(<ImageDialog ocr={{ language: 'zh-Hans+en' }} openOptions={vi.fn()} cancel={cancel} accept={vi.fn()} />)) }

it('keeps the modal open when a file input cancel event bubbles', async () => {
    vi.mocked(loadImageReader).mockResolvedValue({ ImageReader: () => <input type="file" /> })
    await render()
    await act(async () => element.querySelector('input')!.dispatchEvent(new Event('cancel', { bubbles: true })))
    expect(cancel).not.toHaveBeenCalled()
    expect(element.querySelector('dialog')?.open).toBe(true)
})

it.each(['success', 'failure'])('rejects late import %s after closing and reopening', async result => {
    const old = deferred<{ ImageReader: typeof ImageReader }>()
    const staleBody = vi.fn<typeof ImageReader>(() => <input aria-label="Obsolete" autoFocus />)
    const currentBody = vi.fn<typeof ImageReader>(() => <input aria-label="Current" />)
    vi.mocked(loadImageReader).mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ImageReader: currentBody })
    await render()
    expect(element.querySelector('[role=status]')?.textContent).toBe('Loading…')
    await act(async () => root.render(null))
    await render()
    outside.focus()
    await act(async () => {
        if (result === 'success') old.resolve({ ImageReader: staleBody })
        else old.reject(Error('Old load failure'))
    })
    expect(staleBody).not.toHaveBeenCalled()
    expect(element.querySelector('[aria-label=Current]')).not.toBeNull()
    expect(element.textContent).not.toContain('Loading failed')
    expect(document.activeElement).toBe(outside)
})
