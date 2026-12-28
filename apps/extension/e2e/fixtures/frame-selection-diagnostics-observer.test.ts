import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFrameSelectionObserver } from './frame-selection-diagnostics-observer'
import type { DiagnosticObserver } from './frame-selection-diagnostics-types'

const controls: DiagnosticObserver[] = []
const install = (token = 'owner', label: 'root' | 'blank' = 'blank'): DiagnosticObserver => {
    const control = installFrameSelectionObserver({ token, label }); controls.push(control); return control
}
beforeEach(() => {
    document.getSelection()?.removeAllRanges()
    document.body.innerHTML = '<p id="text">A short selected word.</p><span id="word">Term</span><input type="password" value="never-collect-this-secret">'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(2, 4, 100, 20))
    // jsdom has no native Range layout; only the initial/final snapshot uses this method.
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: vi.fn(() => [new DOMRect(2, 4, 30, 20)]) })
})
afterEach(() => { for (const control of controls.splice(0)) control.dispose(control.token); vi.restoreAllMocks() })

describe('private passive document selection observer', () => {
    it('keeps the latest 256 events, exact eviction counts, duplicate events and its own clock', () => {
        const control = install()
        for (let index = 0; index < 300; index++) document.querySelector('#text')!.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }))
        const data = control.finish(control.token)
        expect(data.timeline.events).toHaveLength(256)
        expect(data.timeline).toMatchObject({ dropped: 44, firstSeq: 45, lastSeq: 300 })
        expect(data.timeline.events.map(event => event.seq)).toEqual(Array.from({ length: 256 }, (_, index) => index + 45))
        expect(data.timeline.events.every(event => event.type === 'keyup' && event.trusted === false)).toBe(true)
        expect(data.clock).toEqual({ source: 'document-performance', timeOrigin: performance.timeOrigin, eventTimeStampSource: 'event-timeStamp' })
        expect(data.timeline.events.every((event, index, events) => !index || event.now >= events[index - 1]!.now)).toBe(true)
    })

    it('does not read layout, cancel events, change focus or write Selection during callbacks', () => {
        const range = document.createRange(), text = document.querySelector('#text')!.firstChild!
        range.setStart(text, 2); range.setEnd(text, 7); document.getSelection()!.addRange(range)
        const control = install(), bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect')
        const layoutCalls = bounds.mock.calls.length
        const computed = vi.spyOn(window, 'getComputedStyle')
        const addRange = vi.spyOn(document.getSelection()!, 'addRange'), clear = vi.spyOn(document.getSelection()!, 'removeAllRanges')
        const focus = vi.spyOn(HTMLElement.prototype, 'focus')
        const event = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 10, clientY: 20, button: 0 })
        text.parentElement!.dispatchEvent(event)
        window.dispatchEvent(new Event('scroll'))
        expect(bounds).toHaveBeenCalledTimes(layoutCalls); expect(computed).not.toHaveBeenCalled()
        expect(event.defaultPrevented).toBe(false); expect(addRange).not.toHaveBeenCalled(); expect(clear).not.toHaveBeenCalled(); expect(focus).not.toHaveBeenCalled()
        const data = control.finish(control.token)
        expect(data.timeline.events[0]!.eventTimeStamp).toBe(event.timeStamp)
        expect(data.timeline.events[0]).toMatchObject({ selection: { collapsed: false, length: 5, anchorOffset: 2, focusOffset: 7 }, pointer: { x: 10, y: 20, button: 0 } })
        expect(bounds.mock.calls.length).toBeGreaterThan(layoutCalls)
        expect(JSON.stringify(data)).not.toContain('A short selected word.'); expect(JSON.stringify(data)).not.toContain('never-collect-this-secret')
        expect(JSON.stringify(data)).not.toContain('<p')
    })

    it('records only relevant mount, attribute and removal changes, including the Shadow root', async () => {
        const control = install(), other = document.createElement('div'), host = document.createElement('limid-trigger')
        other.textContent = 'unrelated body text'; document.body.append(other); other.style.display = 'none'
        const button = document.createElement('button'); button.className = 'ai-trigger'; host.attachShadow({ mode: 'open' }).append(button); document.body.append(host)
        await Promise.resolve()
        host.style.left = '12px'; host.hidden = true; button.style.display = 'none'
        await Promise.resolve(); host.remove(); await Promise.resolve()
        const data = control.finish(control.token), types = data.timeline.events.map(event => event.type)
        expect(types).toContain('host-added'); expect(types).toContain('host-attribute'); expect(types).toContain('host-removed')
        expect(data.timeline.events.some(event => event.attribute === 'hidden' && event.host?.hidden)).toBe(true)
        expect(data.timeline.events.some(event => event.host?.node.label === 'trigger-button' && event.host.inline.display === 'none')).toBe(true)
        expect(data.timeline.events.every(event => event.target.label.includes('trigger'))).toBe(true)
        expect(JSON.stringify(data)).not.toContain('unrelated body text')
    })

    it('retires its token on same-URL documentElement replacement and never snapshots the new root', async () => {
        const control = install(), oldRoot = document.documentElement, replacement = document.createElement('html')
        document.querySelector('#text')!.dispatchEvent(new Event('keyup', { bubbles: true }))
        replacement.innerHTML = '<head></head><body><p id="text">Replacement document must stay private.</p></body>'
        try {
            document.replaceChild(replacement, oldRoot); await Promise.resolve()
            document.querySelector('#text')!.dispatchEvent(new Event('keyup', { bubbles: true }))
            const data = control.finish(control.token)
            expect(data.status).toBe('replaced'); expect(data.missingReason).toBe('original-document-or-documentElement-replaced'); expect(data.final).toBeNull()
            expect(data.timeline.events).toHaveLength(1); expect(data.timeline.events[0]!.seq).toBe(1)
            expect(JSON.stringify(data)).not.toContain('Replacement document must stay private.')
        } finally { document.replaceChild(oldRoot, replacement) }
    })

    it('isolates local IDs and buffers, refuses wrong tokens and cleans named listeners exactly once', () => {
        const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener')
        const first = install('first', 'root'), second = install('second', 'blank')
        expect(() => first.finish('second')).toThrow('owner token mismatch')
        document.querySelector('#text')!.dispatchEvent(new Event('keyup', { bubbles: true }))
        const firstData = first.finish('first'); first.dispose('first'); first.dispose('first')
        expect(remove).toHaveBeenCalledTimes(15)
        document.querySelector('#text')!.dispatchEvent(new Event('keyup', { bubbles: true }))
        const secondData = second.finish('second')
        expect(firstData.timeline.events).toHaveLength(1); expect(secondData.timeline.events).toHaveLength(2)
        expect(firstData.timeline.events[0]!.target).toEqual(secondData.timeline.events[0]!.target)
        expect(first.finish('first')).toEqual(firstData)
        expect(add).toHaveBeenCalledTimes(30); expect(remove).toHaveBeenCalledTimes(30)
        for (const [type, listener, options] of add.mock.calls) {
            expect(options).toEqual({ capture: true, passive: true })
            expect(remove.mock.calls.some(call => call[0] === type && call[1] === listener && call[2] === true)).toBe(true)
        }
    })

    it('keeps original pagehide evidence and does not restart for pageshow', () => {
        const control = install()
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
        const data = control.finish(control.token)
        expect(data.status).toBe('replaced'); expect(data.final).toBeNull()
        expect(data.timeline.events.map(event => [event.type, event.persisted])).toEqual([['pagehide', true]])
    })
})
