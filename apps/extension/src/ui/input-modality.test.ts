import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { observeInputModality } from './input-modality'

const NAVIGATION = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' ']
let root: HTMLElement, stop: () => void

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true, ...init }))
    return root.dataset.inputModality
}
function click(target: Element) {
    target.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }))
    return root.dataset.inputModality
}
function add(html: string, parent: ParentNode = root): Element {
    const template = document.createElement('template')
    template.innerHTML = html
    const element = template.content.firstElementChild!
    parent.append(element)
    return element
}

beforeEach(() => { root = document.createElement('main'); document.body.append(root); stop = observeInputModality(root) })
afterEach(() => { stop(); document.body.replaceChildren() })

describe('observeInputModality', () => {
    it.each(['<textarea></textarea>', '<input>', ...['text', 'search', 'url', 'password', 'number'].map(type => `<input type="${type}">`)])(
        'takes the keys of someone who types in %s as typing, and only Tab as navigation', html => {
            const field = add(html)
            expect(click(field)).toBe('pointer')
            for (const key of ['a', ...NAVIGATION]) expect(press(field, key), key).toBe('pointer')
            expect(press(field, 'Tab')).toBe('keyboard')
            for (const key of ['a', ...NAVIGATION]) expect(press(field, key), key).toBe('keyboard')
            expect(click(field)).toBe('pointer')
        })

    it.each(['<button></button>', '<a href="#"></a>', '<div tabindex="0"></div>', ...['checkbox', 'radio', 'range', 'file'].map(type => `<input type="${type}">`)])(
        'takes the same keys on %s as navigation', html => {
            const control = add(html)
            for (const key of ['Tab', ...NAVIGATION]) {
                expect(click(control)).toBe('pointer')
                expect(press(control, key), key).toBe('keyboard')
            }
            expect(click(control)).toBe('pointer')
            for (const key of ['a', 'Escape']) expect(press(control, key), key).toBe('pointer')
            expect(press(control, 'ArrowDown', { altKey: true })).toBe('pointer')
            expect(press(control, 'Enter', { ctrlKey: true })).toBe('pointer')
        })

    it('finds the text field inside the shadow root of a card', () => {
        const shadow = add('<div></div>').attachShadow({ mode: 'open' })
        const field = add('<textarea></textarea>', shadow), button = add('<button></button>', shadow)
        expect(press(field, ' ')).toBe('pointer')
        expect(press(button, ' ')).toBe('keyboard')
    })

    it('ignores keys sent to the document itself and stops with its owner', () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
        expect(root.dataset.inputModality).toBe('keyboard')
        stop()
        expect(press(root, 'Tab')).toBeUndefined()
    })
})
