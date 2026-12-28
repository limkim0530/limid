import { describe, expect, it } from 'vitest'
import { navigationShortcut } from './shortcuts'

const event = (patch: Partial<KeyboardEvent> = {}): KeyboardEvent => new KeyboardEvent('keydown', { key: '[', ctrlKey: true, ...patch })

describe('local navigation shortcuts', () => {
    it('recognizes Ctrl and Cmd brackets', () => {
        expect(navigationShortcut(event())).toBe(-1)
        expect(navigationShortcut(event({ key: ']', ctrlKey: false, metaKey: true }))).toBe(1)
    })
    it.each([{ isComposing: true }, { altKey: true }, { shiftKey: true }, { ctrlKey: false }, { key: 'a' }])('leaves ineligible combinations alone: %j', (patch) => {
        expect(navigationShortcut(event(patch))).toBeUndefined()
    })
    it('ignores events already handled by another control', () => {
        const handled = new KeyboardEvent('keydown', { key: '[', ctrlKey: true, cancelable: true })
        handled.preventDefault()
        expect(navigationShortcut(handled)).toBeUndefined()
    })
    it.each(['input', 'textarea', 'select', 'div'])('does not take shortcuts from editable %s controls', (tag) => {
        const target = document.createElement(tag)
        if (tag === 'div') target.setAttribute('contenteditable', 'true')
        document.body.append(target)
        let direction: -1 | 1 | undefined
        target.addEventListener('keydown', (received) => { direction = navigationShortcut(received) })
        target.dispatchEvent(event())
        target.remove()
        expect(direction).toBeUndefined()
    })
})
