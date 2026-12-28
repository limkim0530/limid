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
function setup(enabled = true) {
    let live = true
    const send = vi.fn(() => true), started = vi.fn()
    const events = vi.spyOn(document, 'addEventListener')
    const options: Extract<ContextualLookupUiOptions, { mode: 'result' }> = { mode: 'result', root: slot, owner: {}, locale: 'en',
        current: () => live, canQuery: () => live, automatic: { get: () => enabled }, view: { body, onSelectionStart: started,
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
    return { send, started, options, intent, select, gesture, button, invalidate: () => { live = false; handle.update(options) }, disable: () => { enabled = false; handle.update(options) } }
}
describe('result intent consumption and retirement', () => {
    it('keeps manual selection and copying with automation off; synthetic events never authorize automation', () => {
        const s = setup(false); s.select()
        body.dispatchEvent(new Event('pointerdown', { bubbles: true })); body.dispatchEvent(new Event('pointerup', { bubbles: true }))
        vi.advanceTimersByTime(600); expect(s.send).not.toHaveBeenCalled()
        expect(s.button().textContent).toBe('Translate selection'); s.button().click(); s.button().click()
        expect(s.send).toHaveBeenCalledOnce(); expect(document.getSelection()!.toString()).toBe('careful sentence')
    })
    it('does not replay a programmatic selection on mount, revalidation or enabling', () => {
        const s = setup(); s.select(); handle.update(s.options)
        vi.advanceTimersByTime(600); expect(s.send).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
    })
    it('uses 499/500ms, retains the deadline on duplicate events and consumes before reentrant manual action', () => {
        const s = setup(); s.gesture(); expect(slot.textContent).toContain('Preparing selection translation')
        vi.advanceTimersByTime(400); document.dispatchEvent(new Event('selectionchange'))
        vi.advanceTimersByTime(99); expect(s.send).not.toHaveBeenCalled()
        s.send.mockImplementation(() => { s.button().click(); return true })
        vi.advanceTimersByTime(1); expect(s.send).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0)
    })
    it('manual activation at 499ms cancels the automatic ticket before accepting once', () => {
        const s = setup(); s.gesture(); vi.advanceTimersByTime(499); s.button().click()
        expect(s.send).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0)
        vi.advanceTimersByTime(600); expect(s.send).toHaveBeenCalledOnce()
    })
    it.each(['copy', 'cut', 'paste', 'contextmenu', 'tab'] as const)('%s cancels the pending deadline while leaving a manual candidate', kind => {
        const s = setup(); s.gesture(); vi.advanceTimersByTime(499)
        if (kind === 'tab') s.intent('keydown', { key: 'Tab' })
        else document.dispatchEvent(new Event(kind))
        expect(slot.textContent).not.toContain('Preparing selection translation'); expect(vi.getTimerCount()).toBe(0)
        expect(document.getSelection()!.toString()).toBe('careful sentence')
        vi.advanceTimersByTime(1000); expect(s.send).not.toHaveBeenCalled(); s.button().click(); expect(s.send).toHaveBeenCalledOnce()
    })
    it.each(['outside', 'focus', 'composition', 'pointercancel', 'owner', 'off', 'visibility', 'retire'])('%s retires a pending intent and never sends at its old deadline', kind => {
        const s = setup(); s.gesture(); vi.advanceTimersByTime(499)
        if (kind === 'outside') s.intent('pointerdown', {}, [document.body, document])
        else if (kind === 'focus') s.intent('focusin', {}, [document.body, document])
        else if (kind === 'composition') s.intent('compositionstart')
        else if (kind === 'pointercancel') s.intent('pointercancel')
        else if (kind === 'owner') s.invalidate()
        else if (kind === 'off') s.disable()
        else if (kind === 'visibility') document.dispatchEvent(new Event('visibilitychange'))
        else handle.retire()
        expect(slot.textContent).not.toContain('Preparing selection translation'); expect(vi.getTimerCount()).toBe(0)
        vi.advanceTimersByTime(1000); expect(s.send).not.toHaveBeenCalled()
    })
    it('changing a selection cancels the first ticket, then waits a fresh complete period', () => {
        const s = setup(); s.gesture(); vi.advanceTimersByTime(499); s.gesture(19, 21)
        vi.advanceTimersByTime(1); expect(s.send).not.toHaveBeenCalled()
        vi.advanceTimersByTime(498); expect(s.send).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1); expect(s.send).toHaveBeenCalledOnce()
    })
    it.each([['Meta', 'Shift'], ['Shift', 'Meta']])('takes a Cmd+Shift+Arrow selection when Command goes up, released %s first', (first) => {
        const s = setup()
        s.intent('keydown', { key: 'ArrowRight', metaKey: true, shiftKey: true }); s.select()
        vi.advanceTimersByTime(600); expect(s.button().closest<HTMLElement>('.selection-bar')!.hidden).toBe(true)
        if (first === 'Shift') { s.intent('keyup', { key: 'Shift', metaKey: true }); expect(vi.getTimerCount()).toBe(0) }
        s.intent('keyup', { key: 'Meta' })
        expect(s.button().closest<HTMLElement>('.selection-bar')!.hidden).toBe(false)
        vi.advanceTimersByTime(499); expect(s.send).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1); expect(s.send).toHaveBeenCalledOnce()
    })
    it('takes an Option+Shift+Arrow word selection, but never an arrow with Option alone', () => {
        const s = setup()
        s.intent('keydown', { key: 'ArrowRight', altKey: true }); s.select(); s.intent('keyup', { key: 'ArrowRight', altKey: true })
        vi.advanceTimersByTime(600); expect(s.send).not.toHaveBeenCalled()
        s.intent('keydown', { key: 'ArrowRight', altKey: true, shiftKey: true }); s.select(2, 21); s.intent('keyup', { key: 'ArrowRight', altKey: true, shiftKey: true })
        vi.advanceTimersByTime(500); expect(s.send).toHaveBeenCalledOnce()
    })
    it('clearing rejects late callbacks and cancellation clears only its own native range', () => {
        const s = setup(); s.gesture(); vi.advanceTimersByTime(499)
        expect(handle.dismiss?.()).toBe(true); expect(document.getSelection()!.isCollapsed).toBe(true)
        vi.advanceTimersByTime(1000); expect(s.send).not.toHaveBeenCalled()
        const outside = document.createElement('p'); outside.textContent = 'outside'; document.body.append(outside)
        s.select(); const range = document.createRange(); range.selectNodeContents(outside)
        document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
        handle.dismiss?.(); expect(document.getSelection()!.toString()).toBe('outside')
    })
    it('rejects a changed native selection at the deadline even before selectionchange is delivered', () => {
        const s = setup(); s.gesture(); vi.advanceTimersByTime(499)
        document.getSelection()!.collapse(body.firstChild, 0)
        vi.advanceTimersByTime(1); expect(s.send).not.toHaveBeenCalled()
    })
})
