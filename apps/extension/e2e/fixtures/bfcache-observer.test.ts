import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installBfcacheObserver, type BfcacheDocumentObserver } from './bfcache-observer'

const controls: BfcacheDocumentObserver[] = []
let counter = 0
const install = (key = `cache-test-${++counter}`) => {
    const observer = installBfcacheObserver({ key, urls: [location.href, location.href + 'b'] })!
    controls.push(observer)
    return observer
}
beforeEach(() => { document.body.innerHTML = '<p>Private source text</p><input type="password" value="private-key">' })
afterEach(() => { for (const observer of controls.splice(0)) observer.dispose(); vi.restoreAllMocks() })

describe('Page-local finite cache observer', () => {
    it('keeps the latest 16 transitions, exact dropped counts and original document clock without duplicating a restore', () => {
        const observer = install()
        for (let index = 0; index < 21; index++) window.dispatchEvent(new PageTransitionEvent(index % 2 ? 'pagehide' : 'pageshow', { persisted: index > 0 }))
        const snapshot = observer.read()
        expect(snapshot).toMatchObject({ status: 'current', url: location.href, timeOrigin: performance.timeOrigin, total: 21, dropped: 5 })
        expect(snapshot.events.map(event => event.seq)).toEqual(Array.from({ length: 16 }, (_, index) => index + 6))
        expect(snapshot.events.every(event => !event.trusted && Number.isFinite(event.now))).toBe(true)
        expect(snapshot.token).toBe(observer.read().token)
        snapshot.events[0]!.persisted = false
        expect(observer.read().events[0]!.persisted).toBe(true)
        const serialized = JSON.stringify(snapshot)
        expect(serialized).not.toContain('Private source text'); expect(serialized).not.toContain('private-key')
    })

    it('observes untrusted transitions honestly and never cancels an event or writes page selection, focus or DOM', () => {
        const selection = document.getSelection()!, range = document.createRange()
        range.selectNodeContents(document.querySelector('p')!); selection.addRange(range)
        const observer = install(), html = document.body.innerHTML
        const clear = vi.spyOn(selection, 'removeAllRanges'), focus = vi.spyOn(HTMLElement.prototype, 'focus'), timer = vi.spyOn(window, 'setInterval')
        const event = new PageTransitionEvent('pagehide', { persisted: true, cancelable: true })
        window.dispatchEvent(event)
        expect(observer.read().events[0]).toMatchObject({ type: 'pagehide', persisted: true, trusted: false })
        expect(event.defaultPrevented).toBe(false); expect(clear).not.toHaveBeenCalled(); expect(focus).not.toHaveBeenCalled(); expect(timer).not.toHaveBeenCalled()
        expect(document.body.innerHTML).toBe(html)
        selection.removeAllRanges()
    })

    it('retires permanently on a same-realm root replacement, including a subsequent restoration of the old root', () => {
        const observer = install(), original = document.documentElement, replacement = document.createElement('html')
        replacement.innerHTML = '<head></head><body>Replacement private text</body>'
        try {
            document.replaceChild(replacement, original)
            expect(observer.read().status).toBe('replaced')
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
            expect(observer.read().total).toBe(0)
            document.replaceChild(original, replacement)
            expect(observer.read().status).toBe('replaced')
        } finally { if (document.documentElement !== original) document.replaceChild(original, document.documentElement) }
    })

    it('binds the parser-created root when installed before documentElement exists', () => {
        const original = document.documentElement
        document.removeChild(original)
        try {
            const observer = install()
            document.append(original)
            document.dispatchEvent(new Event('DOMContentLoaded'))
            window.dispatchEvent(new PageTransitionEvent('pageshow'))
            expect(observer.read()).toMatchObject({ status: 'current', total: 1 })
            document.removeChild(original)
            expect(observer.read().status).toBe('replaced')
        } finally { if (!document.documentElement) document.append(original) }
    })

    it('cleans the exact named listeners once and leaves another observer independent', () => {
        const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener')
        const docRemove = vi.spyOn(document, 'removeEventListener'), first = install(), second = install()
        window.dispatchEvent(new PageTransitionEvent('pageshow'))
        first.dispose(); first.dispose()
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
        expect(first.read()).toMatchObject({ status: 'disposed', total: 1 })
        expect(second.read()).toMatchObject({ status: 'current', total: 2 })
        expect(remove).toHaveBeenCalledTimes(2); expect(docRemove).toHaveBeenCalledTimes(1)
        for (const [type, listener] of add.mock.calls.slice(0, 2)) expect(remove.mock.calls.some(call => call[0] === type && call[1] === listener && call[2] === true)).toBe(true)
    })

    it('does not install outside its two allowed root URLs and rejects a duplicate owner key', () => {
        expect(installBfcacheObserver({ key: 'not-allowed', urls: ['https://example.com/a', 'https://example.com/b'] })).toBeUndefined()
        expect(Reflect.has(window, 'not-allowed')).toBe(false)
        install('same-cache-key')
        expect(() => install('same-cache-key')).toThrow('already installed')
    })
})
