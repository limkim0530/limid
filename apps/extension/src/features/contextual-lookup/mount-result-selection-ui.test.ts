import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContextualLookupUiHandle, ContextualLookupUiOptions } from './contextual-lookup-ui-api'
import { mountContextualLookupUi } from './mount-contextual-lookup-ui'

let body: HTMLDivElement, slot: HTMLDivElement, handle: ContextualLookupUiHandle
beforeEach(() => {
    vi.useFakeTimers(); body = document.createElement('div'); slot = document.createElement('div')
    body.dataset.aiResultText = ''; body.tabIndex = 0; body.textContent = 'A careful sentence to translate.'
    document.body.append(body, slot)
})
afterEach(() => { handle?.retire(); document.getSelection()?.removeAllRanges(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.useRealTimers() })
function setup() {
    let live = true
    const send = vi.fn(() => true), started = vi.fn()
    const events = vi.spyOn(document, 'addEventListener')
    const options: Extract<ContextualLookupUiOptions, { mode: 'result' }> = { mode: 'result', root: slot, owner: {}, locale: 'en',
        current: () => live, canQuery: () => live, view: { body, onSelectionStart: started,
            capture: text => ({ key: text, current: () => live, submit: send }) } }
    handle = mountContextualLookupUi(options)
    // Unit intent input only. Browser tests separately establish trusted native gestures.
    const intent = (type: string, props: Record<string, unknown> = {}, path: EventTarget[] = [body, document]): void => {
        const event = { isTrusted: true, isPrimary: true, button: 0, pointerId: 1, composedPath: () => path, ...props } as unknown as Event
        for (const [name, listener] of events.mock.calls) if (name === type && typeof listener === 'function') listener(event)
    }
    const select = (start = 2, end = 18): void => {
        const range = document.createRange(); range.setStart(body.firstChild!, start); range.setEnd(body.firstChild!, end)
        const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
    }
    const gesture = (start = 2, end = 18): void => { intent('pointerdown'); select(start, end); intent('pointerup') }
    const button = () => slot.querySelector<HTMLButtonElement>('button')!
    const shown = () => !button().closest<HTMLElement>('.selection-bar')!.hidden
    return { send, started, options, intent, select, gesture, button, shown, invalidate: () => { live = false; handle.update(options) } }
}
describe('result selection waits for its button', () => {
    it('sends a selection once, only from the button, and leaves it selected', () => {
        const s = setup(); s.gesture()
        vi.advanceTimersByTime(1000); expect(s.send).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
        expect(slot.querySelector<HTMLElement>('[role="status"]')!.hidden).toBe(true)
        expect(s.button().textContent).toBe('Translate selection'); s.button().click(); s.button().click()
        expect(s.send).toHaveBeenCalledOnce(); expect(document.getSelection()!.toString()).toBe('careful sentence')
    })
    it('offers a selection made by a program and keeps it through updates without sending it', () => {
        const s = setup(); s.select(); handle.update(s.options)
        vi.advanceTimersByTime(1000); expect(s.shown()).toBe(true); expect(s.send).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
    })
    it('shows the button only after the pointer is released', () => {
        const s = setup(); s.intent('pointerdown'); s.select(); expect(s.shown()).toBe(false)
        s.intent('pointerup'); expect(s.shown()).toBe(true)
    })
    it.each(['copy', 'cut', 'paste', 'contextmenu', 'tab'] as const)('%s keeps the selection and its button', kind => {
        const s = setup(); s.gesture()
        if (kind === 'tab') s.intent('keydown', { key: 'Tab' })
        else document.dispatchEvent(new Event(kind))
        expect(document.getSelection()!.toString()).toBe('careful sentence')
        expect(s.send).not.toHaveBeenCalled(); s.button().click(); expect(s.send).toHaveBeenCalledOnce()
    })
    it.each(['outside', 'focus', 'composition', 'pointercancel', 'owner', 'visibility', 'retire'])('%s takes the button away', kind => {
        const s = setup(); s.gesture(); const button = s.button()
        if (kind === 'outside') s.intent('pointerdown', {}, [document.body, document])
        else if (kind === 'focus') s.intent('focusin', {}, [document.body, document])
        else if (kind === 'composition') s.intent('compositionstart')
        else if (kind === 'pointercancel') s.intent('pointercancel')
        else if (kind === 'owner') s.invalidate()
        else if (kind === 'visibility') document.dispatchEvent(new Event('visibilitychange'))
        else handle.retire()
        expect(slot.querySelector('.selection-bar:not([hidden])')).toBeNull()
        button.click(); expect(s.send).not.toHaveBeenCalled()
    })
    it.each([['Meta', 'Shift'], ['Shift', 'Meta']])('takes a Cmd+Shift+Arrow selection when Command goes up, released %s first', (first) => {
        const s = setup()
        s.intent('keydown', { key: 'ArrowRight', metaKey: true, shiftKey: true }); s.select(); expect(s.shown()).toBe(false)
        if (first === 'Shift') { s.intent('keyup', { key: 'Shift', metaKey: true }); expect(s.shown()).toBe(false) }
        s.intent('keyup', { key: 'Meta' }); expect(s.shown()).toBe(true)
    })
    it('takes an Option+Shift+Arrow word selection when the arrow goes up', () => {
        const s = setup()
        s.intent('keydown', { key: 'ArrowRight', altKey: true, shiftKey: true }); s.select(2, 21); expect(s.shown()).toBe(false)
        s.intent('keyup', { key: 'ArrowRight', altKey: true, shiftKey: true }); expect(s.shown()).toBe(true)
    })
    it('cancellation clears only its own native range', () => {
        const s = setup(); s.gesture()
        expect(handle.dismiss?.()).toBe(true); expect(document.getSelection()!.isCollapsed).toBe(true); expect(s.shown()).toBe(false)
        const outside = document.createElement('p'); outside.textContent = 'outside'; document.body.append(outside)
        s.select(); const range = document.createRange(); range.selectNodeContents(outside)
        document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
        handle.dismiss?.(); expect(document.getSelection()!.toString()).toBe('outside')
    })
    it('rejects a changed native selection even before selectionchange is delivered', () => {
        const s = setup(); s.gesture()
        document.getSelection()!.collapse(body.firstChild, 0)
        s.button().click(); expect(s.send).not.toHaveBeenCalled()
    })
})
