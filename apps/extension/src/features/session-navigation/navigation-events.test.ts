import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installSideButtonNavigation, navigationShortcut } from './navigation-events'

let surface: HTMLElement, inside: HTMLButtonElement, outside: HTMLButtonElement
let disposers: (() => void)[]
beforeEach(() => {
    vi.useFakeTimers()
    surface = document.createElement('section')
    inside = document.createElement('button')
    outside = document.createElement('button')
    surface.append(inside)
    document.body.append(surface, outside)
    disposers = []
})
afterEach(() => { for (const dispose of disposers) dispose(); vi.useRealTimers(); document.body.replaceChildren() })
function pointer(type: string, target: EventTarget, init: PointerEventInit = {}, prevented = false): MouseEvent {
    const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button: 3, ...init })
    Object.defineProperties(event, { pointerId: { value: init.pointerId ?? 1 }, pointerType: { value: init.pointerType ?? 'mouse' } })
    if (prevented) event.preventDefault()
    target.dispatchEvent(event)
    return event
}
function mouse(type: string, target: EventTarget, button = 3): MouseEvent {
    const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button })
    target.dispatchEvent(event)
    return event
}
function install(navigate = vi.fn(() => true), enabled = () => true) {
    const focus = vi.fn()
    const dispose = installSideButtonNavigation({ surface, navigate, focus, enabled })
    disposers.push(dispose)
    return { navigate, focus, dispose }
}

describe('local bracket shortcuts', () => {
    it.each([{ key: '[', ctrlKey: true, direction: -1 }, { key: ']', metaKey: true, direction: 1 }])('handles $key with the platform modifier', init => {
        let result: number | undefined
        surface.addEventListener('keydown', event => { result = navigationShortcut(event) })
        inside.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
        expect(result).toBe(init.direction)
    })
    it.each(['input', 'textarea', 'select', 'div'])('checks %s inside a Shadow root, even though the document target is the host', tag => {
        const host = document.createElement('div'), shadow = host.attachShadow({ mode: 'open' }), field = document.createElement(tag)
        if (tag === 'div') field.setAttribute('contenteditable', 'true')
        shadow.append(field); surface.append(host)
        let result: number | undefined, target: EventTarget | null = null
        const listener = (event: KeyboardEvent): void => { target = event.target; result = navigationShortcut(event) }
        document.addEventListener('keydown', listener)
        field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, key: '[', ctrlKey: true }))
        document.removeEventListener('keydown', listener)
        expect(target).toBe(host)
        expect(result).toBeUndefined()
    })
    it.each([{ isComposing: true }, { altKey: true }, { shiftKey: true }, { ctrlKey: false }, { key: 'ArrowLeft' }])('leaves an ineligible key to its original owner: %j', change => {
        const event = new KeyboardEvent('keydown', { key: '[', ctrlKey: true, ...change })
        expect(navigationShortcut(event)).toBeUndefined()
    })
    it('ignores an already handled key and allows readonly non-editing content', () => {
        const event = new KeyboardEvent('keydown', { key: '[', ctrlKey: true, cancelable: true })
        event.preventDefault()
        expect(navigationShortcut(event)).toBeUndefined()
        const leaf = document.createElement('span')
        leaf.setAttribute('contenteditable', 'false'); surface.append(leaf)
        let result: number | undefined
        surface.addEventListener('keydown', event => { result = navigationShortcut(event) })
        leaf.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true, bubbles: true }))
        expect(result).toBe(-1)
    })
    it.each(['combobox', 'listbox'])('leaves shortcuts on a page %s and its descendants to the control', role => {
        const control = document.createElement(role === 'combobox' ? 'button' : 'div')
        control.setAttribute('role', role)
        const leaf = document.createElement('span')
        control.append(leaf); surface.append(control)
        let result: number | undefined
        surface.addEventListener('keydown', event => { result = navigationShortcut(event) })
        leaf.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true, bubbles: true }))
        expect(result).toBeUndefined()
    })
})

describe('complete side-button press ownership', () => {
    it.each([{ button: 3, direction: -1 }, { button: 4, direction: 1 }])('moves once on button $button and consumes its complete native event sequence', ({ button, direction }) => {
        const { navigate, focus } = install()
        expect(pointer('pointerdown', inside, { button }).defaultPrevented).toBe(true)
        expect(mouse('mousedown', inside, button).defaultPrevented).toBe(true)
        expect(pointer('pointerup', inside, { button }).defaultPrevented).toBe(true)
        expect(mouse('mouseup', inside, button).defaultPrevented).toBe(true)
        expect(mouse('auxclick', inside, button).defaultPrevented).toBe(true)
        expect(navigate).toHaveBeenCalledExactlyOnceWith(direction)
        expect(focus).toHaveBeenCalledOnce()
        expect(mouse('auxclick', inside, button).defaultPrevented).toBe(false)
    })
    it('keeps an owned press across task/focus replacement and release outside its surface', () => {
        const { navigate } = install()
        pointer('pointerdown', inside)
        inside.remove()
        surface.append(document.createElement('p'))
        expect(pointer('pointerup', outside).defaultPrevented).toBe(true)
        expect(mouse('auxclick', outside).defaultPrevented).toBe(true)
        expect(navigate).toHaveBeenCalledOnce()
    })
    it('does not time out a long held button or merge two actual consecutive presses', () => {
        const { navigate } = install()
        pointer('pointerdown', inside)
        vi.advanceTimersByTime(60_000)
        expect(pointer('pointerup', outside).defaultPrevented).toBe(true)
        mouse('auxclick', outside)
        pointer('pointerdown', inside)
        pointer('pointerup', inside)
        mouse('auxclick', inside)
        expect(navigate).toHaveBeenCalledTimes(2)
    })
    it('cleans a released press at end of turn in an environment with no auxclick', () => {
        install()
        pointer('pointerdown', inside)
        pointer('pointerup', inside)
        expect(vi.getTimerCount()).toBe(1)
        vi.runOnlyPendingTimers()
        expect(mouse('auxclick', outside).defaultPrevented).toBe(false)
        expect(vi.getTimerCount()).toBe(0)
    })
    it.each([{ button: 0 }, { button: 1 }, { button: 2 }, { pointerType: 'pen' }, { pointerType: 'touch' }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { cancelable: false }])('does not claim ineligible down %j', init => {
        const { navigate } = install()
        expect(pointer('pointerdown', inside, init).defaultPrevented).toBe(false)
        expect(pointer('pointerup', inside, init).defaultPrevented).toBe(false)
        expect(navigate).not.toHaveBeenCalled()
    })
    it('does not claim a prevented press, a press outside, or a disabled current workspace', () => {
        let enabled = true
        const { navigate } = install(vi.fn(() => true), () => enabled)
        pointer('pointerdown', inside, {}, true)
        expect(mouse('auxclick', inside).defaultPrevented).toBe(false)
        expect(pointer('pointerdown', outside).defaultPrevented).toBe(false)
        enabled = false
        expect(pointer('pointerdown', inside).defaultPrevented).toBe(false)
        expect(navigate).not.toHaveBeenCalled()
    })
    it('does not start from mousedown/auxclick alone or acquire a target which appeared only after down', () => {
        let target = false
        const { navigate, focus } = install(vi.fn(() => target))
        expect(pointer('pointerdown', inside).defaultPrevented).toBe(false)
        target = true
        expect(mouse('mousedown', inside).defaultPrevented).toBe(false)
        expect(pointer('pointerup', inside).defaultPrevented).toBe(false)
        expect(mouse('auxclick', inside).defaultPrevented).toBe(false)
        expect(navigate).toHaveBeenCalledOnce()
        expect(focus).not.toHaveBeenCalled()
    })
    it.each(['input', 'textarea', 'select', 'div'])('leaves side buttons over editing %s descendants to the browser', tag => {
        const host = document.createElement('div'), shadow = host.attachShadow({ mode: 'open' }), field = document.createElement(tag)
        if (tag === 'div') field.setAttribute('contenteditable', 'true')
        shadow.append(field); surface.append(host)
        const { navigate } = install()
        expect(pointer('pointerdown', field).defaultPrevented).toBe(false)
        expect(navigate).not.toHaveBeenCalled()
    })
    it.each(['combobox', 'listbox'])('leaves a side-button press over a page %s descendant to the control', role => {
        const control = document.createElement(role === 'combobox' ? 'button' : 'div')
        control.setAttribute('role', role)
        const leaf = document.createElement('span')
        control.append(leaf); surface.append(control)
        const { navigate, focus } = install()
        expect(pointer('pointerdown', leaf).defaultPrevented).toBe(false)
        expect(navigate).not.toHaveBeenCalled()
        expect(focus).not.toHaveBeenCalled()
    })
    it.each(['blur', 'pagehide', 'pointercancel', 'dispose'])('clears the exact press and timer on %s', kind => {
        const { dispose } = install()
        pointer('pointerdown', inside)
        pointer('pointerup', inside)
        if (kind === 'dispose') dispose()
        else if (kind === 'pointercancel') pointer('pointercancel', inside)
        else window.dispatchEvent(new Event(kind))
        expect(vi.getTimerCount()).toBe(0)
        expect(mouse('auxclick', outside).defaultPrevented).toBe(false)
    })
    it('does not let an old disposer remove new listeners and keeps unmatched pointer releases separate', () => {
        const old = install()
        old.dispose()
        const next = install()
        old.dispose()
        pointer('pointerdown', inside)
        expect(pointer('pointerup', outside, { pointerId: 2 }).defaultPrevented).toBe(false)
        expect(pointer('pointerup', outside).defaultPrevented).toBe(true)
        mouse('auxclick', outside)
        expect(old.navigate).not.toHaveBeenCalled()
        expect(next.navigate).toHaveBeenCalledOnce()
    })
})
