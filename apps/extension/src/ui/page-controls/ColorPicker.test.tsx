import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { preparePageSelectDom } from '../../test-utils/page-controls'
import { ColorPicker } from './ColorPicker'

let root: Root, element: HTMLDivElement
const change = vi.fn()
const labels = { area: 'Area', areaValue: (saturation: number, brightness: number) => `${saturation}/${brightness}`, hue: 'Hue', code: 'Code', screen: 'Screen' }
function Harness({ initial, disabled = false }: { initial: string; disabled?: boolean }) {
    const [value, setValue] = useState(initial)
    return <ColorPicker value={value} disabled={disabled} labels={labels} onChange={next => { change(next); setValue(next) }} />
}
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    preparePageSelectDom()
    change.mockReset()
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const render = async (initial: string, disabled = false) => { await act(async () => root.render(<Harness key={initial} initial={initial} disabled={disabled} />)) }
const area = () => element.querySelector<HTMLElement>('[role="slider"]')!
const hue = () => element.querySelector<HTMLInputElement>('[aria-label="Hue"]')!
const code = () => element.querySelector<HTMLInputElement>('[aria-label="Code"]')!
async function type(input: HTMLInputElement, value: string) {
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
const press = async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    await act(async () => { area().dispatchEvent(event) })
    return event
}
const pointer = async (kind: string, clientX: number, clientY: number, button = 0) => { await act(async () => { area().dispatchEvent(new MouseEvent(kind, { bubbles: true, clientX, clientY, button })) }) }

describe('ColorPicker', () => {
    it('shows one color in the area, the hue slider and the code', async () => {
        await render('#4080ff')
        expect(area().getAttribute('aria-valuetext')).toBe('75/100')
        expect(area().getAttribute('aria-valuenow')).toBe('75')
        expect(hue().value).toBe('220')
        expect(code().value).toBe('#4080FF')
    })
    it('moves saturation and brightness with the arrow keys, ten times as far with Shift, and stops at the edges', async () => {
        await render('#4080ff')
        expect((await press('ArrowLeft')).defaultPrevented).toBe(true)
        expect(area().getAttribute('aria-valuetext')).toBe('74/100')
        await press('ArrowDown', { shiftKey: true })
        expect(area().getAttribute('aria-valuetext')).toBe('74/90')
        for (let step = 0; step < 12; step += 1) await press('ArrowRight', { shiftKey: true })
        expect(area().getAttribute('aria-valuetext')).toBe('100/90')
        change.mockReset()
        await press('ArrowRight')
        expect((await press('ArrowRight', { ctrlKey: true })).defaultPrevented).toBe(false)
        expect((await press('Tab')).defaultPrevented).toBe(false)
        expect(change).not.toHaveBeenCalled()
    })
    it('follows the pointer inside the area and past its corner', async () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 10, y: 10, width: 200, height: 100 }))
        vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementation(() => undefined)
        const capture = vi.spyOn(HTMLElement.prototype, 'hasPointerCapture').mockReturnValue(false)
        await render('#ff0000')
        await pointer('pointermove', 20, 20)
        await pointer('pointerdown', 110, 60, 2)
        expect(change).not.toHaveBeenCalled()
        await pointer('pointerdown', 110, 60)
        expect(change).toHaveBeenLastCalledWith('#804040')
        capture.mockReturnValue(true)
        await pointer('pointermove', 900, -50)
        expect(change).toHaveBeenLastCalledWith('#ff0000')
        await pointer('pointermove', -50, 900)
        expect(change).toHaveBeenLastCalledWith('#000000')
    })
    it('keeps the hue while the color passes through grey and black', async () => {
        await render('#4080ff')
        for (let step = 0; step < 10; step += 1) await press('ArrowDown', { shiftKey: true })
        expect(code().value).toBe('#000000')
        expect([hue().value, area().getAttribute('aria-valuetext')]).toEqual(['220', '75/0'])
        await type(hue(), '120')
        for (let step = 0; step < 10; step += 1) await press('ArrowUp', { shiftKey: true })
        expect(code().value).toBe('#40FF40')
    })
    it('reads long and short codes while typing, marks an unfinished one and shows the real color again after leaving', async () => {
        await render('#4080ff')
        await type(code(), '#0a')
        expect(code().getAttribute('aria-invalid')).toBe('true')
        expect(change).not.toHaveBeenCalled()
        await type(code(), '#0af')
        expect(change).toHaveBeenCalledExactlyOnceWith('#00aaff')
        expect([code().value, code().getAttribute('aria-invalid')]).toEqual(['#0af', 'false'])
        await act(async () => { code().focus(); code().blur() })
        expect(code().value).toBe('#00AAFF')
    })
    it('offers the screen picker only where Chrome has one, and stays unchanged when it is cancelled', async () => {
        await render('#4080ff')
        expect(element.querySelector('button')).toBeNull()
        const open = vi.fn<(options: { signal: AbortSignal }) => Promise<{ sRGBHex: string }>>()
        vi.stubGlobal('EyeDropper', class { open = open })
        await render('#4080fe')
        const button = element.querySelector<HTMLButtonElement>('button')!
        expect(button.getAttribute('aria-label')).toBe('Screen')
        open.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'))
        await act(async () => { button.click() })
        expect(change).not.toHaveBeenCalled()
        open.mockResolvedValueOnce({ sRGBHex: '#C81E2E' })
        await act(async () => { button.click() })
        expect(change).toHaveBeenCalledExactlyOnceWith('#c81e2e')
    })
    it('ignores a screen color that arrives after the picker was closed', async () => {
        let finish!: (value: { sRGBHex: string }) => void
        let signal: AbortSignal | undefined
        vi.stubGlobal('EyeDropper', class { open(options: { signal: AbortSignal }) { signal = options.signal; return new Promise<{ sRGBHex: string }>(resolve => { finish = resolve }) } })
        await render('#4080ff')
        await act(async () => { element.querySelector<HTMLButtonElement>('button')!.click() })
        await act(async () => { root.render(null) })
        expect(signal?.aborted).toBe(true)
        await act(async () => { finish({ sRGBHex: '#c81e2e' }) })
        expect(change).not.toHaveBeenCalled()
    })
    it('stays still while disabled', async () => {
        await render('#4080ff', true)
        await press('ArrowLeft')
        await pointer('pointerdown', 0, 0)
        expect(change).not.toHaveBeenCalled()
        expect([area().tabIndex, area().getAttribute('aria-disabled'), hue().disabled, code().disabled]).toEqual([-1, 'true', true, true])
    })
})
