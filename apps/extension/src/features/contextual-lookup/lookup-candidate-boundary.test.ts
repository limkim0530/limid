import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindLookupCandidateBoundary } from './lookup-candidate-boundary'

let root: HTMLDivElement, field: HTMLTextAreaElement, submit: HTMLButtonElement, slot: HTMLDivElement, outside: HTMLButtonElement
let boundary: ReturnType<typeof bindLookupCandidateBoundary>, current: boolean
const clear = vi.fn()
beforeEach(() => {
    current = true; clear.mockClear()
    root = document.createElement('div'); field = document.createElement('textarea'); field.value = 'abc'
    slot = document.createElement('div'); slot.style.minHeight = '8px'
    submit = document.createElement('button'); outside = document.createElement('button')
    slot.append(submit); root.append(field, slot, outside); document.body.append(root)
    vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 41.5))
    boundary = bindLookupCandidateBoundary(field, submit, slot, () => current, clear)
    field.focus(); field.setSelectionRange(1, 2)
})
afterEach(() => { boundary.retire(); root.remove(); vi.restoreAllMocks() })
const pressOutside = () => outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))

describe('candidate press lifetime', () => {
    it.each(['click', 'pointercancel', 'blur', 'hidden'])('clears immediately and releases temporary height on %s', event => {
        pressOutside()
        expect(clear).toHaveBeenCalledOnce(); expect(field.selectionStart).toBe(2); expect(field.selectionEnd).toBe(2)
        expect(slot.style.minHeight).toBe('41.5px')
        if (event === 'blur') window.dispatchEvent(new Event('blur'))
        else if (event === 'hidden') { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange')) }
        else outside.dispatchEvent(new MouseEvent(event, { bubbles: true }))
        expect(slot.style.minHeight).toBe('8px')
    })
    it('retirement restores height, cancels the frame and rejects a late callback or old listener', () => {
        let frame: FrameRequestCallback | undefined
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frame = callback; return 12 })
        const cancel = vi.spyOn(window, 'cancelAnimationFrame')
        pressOutside(); outside.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
        boundary.retire(); current = false
        expect(cancel).toHaveBeenCalledWith(12); expect(slot.style.minHeight).toBe('8px')
        frame?.(0); pressOutside(); window.dispatchEvent(new Event('blur'))
        expect(clear).toHaveBeenCalledOnce(); expect(slot.style.minHeight).toBe('8px'); expect(boundary.canRead()).toBe(false)
    })
    it('does not generate native selection events for a detached or already collapsed field', () => {
        field.setSelectionRange(2, 2)
        const select = vi.spyOn(field, 'setSelectionRange')
        boundary.clear(); expect(select).not.toHaveBeenCalled()
        field.setSelectionRange(1, 2); select.mockClear(); field.remove()
        boundary.clear(); expect(select).not.toHaveBeenCalled(); expect(clear).toHaveBeenCalledTimes(2)
    })
    it.each(['disabled', 'hidden'] as const)('preserves actual focus to submit but clears an invalid %s target', mode => {
        submit.focus(); expect(clear).not.toHaveBeenCalled(); expect(field.selectionStart).toBe(1)
        field.focus(); submit[mode] = true
        field.dispatchEvent(new FocusEvent('blur', { relatedTarget: submit }))
        expect(clear).toHaveBeenCalledOnce(); expect(field.selectionStart).toBe(field.selectionEnd)
    })
})
