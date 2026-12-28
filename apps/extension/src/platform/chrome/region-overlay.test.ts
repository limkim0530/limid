import { afterEach, describe, expect, it } from 'vitest'
import { mountRegionOverlay, readRegionImageRect, REGION_OVERLAY_CLOSE } from './region-overlay'

const URL_A = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/region-capture.html#s1'
const hosts = (): Element[] => [...document.querySelectorAll('limid-region')]

afterEach(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: REGION_OVERLAY_CLOSE } }))
    for (const host of hosts()) host.remove()
    document.body.replaceChildren()
})

describe('injected area overlay', () => {
    it('mounts one top-level host and replaces an earlier one', () => {
        mountRegionOverlay(URL_A, REGION_OVERLAY_CLOSE)
        mountRegionOverlay(URL_A.replace('#s1', '#s2'), REGION_OVERLAY_CLOSE)
        expect(hosts()).toHaveLength(1)
        const host = hosts()[0]!
        expect(host.parentElement).toBe(document.documentElement)
        expect(host.getAttribute('popover')).toBe('manual')
        expect(host.getAttribute('style')).toContain('z-index: 2147483647 !important;')
        // The shadow root is closed: the page cannot reach the frame through the host.
        expect(host.shadowRoot).toBeNull()
    })

    it('closes only for its own frame and restores the page focus', () => {
        const input = document.createElement('input')
        document.body.append(input)
        input.focus()
        mountRegionOverlay(URL_A, REGION_OVERLAY_CLOSE)
        // Same data from the page itself or a foreign origin is ignored.
        window.dispatchEvent(new MessageEvent('message', { data: { type: REGION_OVERLAY_CLOSE }, source: window, origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' }))
        window.dispatchEvent(new MessageEvent('message', { data: { type: REGION_OVERLAY_CLOSE }, origin: 'https://evil.example' }))
        expect(hosts()).toHaveLength(1)
        expect(document.activeElement).not.toBe(input)
        // Each mount registers a replacement hook; calling it is what a later mount does.
        const replace = (globalThis as unknown as Record<string, unknown>).__limidRegionOverlay
        expect(typeof replace).toBe('function')
        ;(replace as () => void)()
        expect(hosts()).toEqual([])
        expect(document.activeElement).toBe(input)
    })
})

describe('right-clicked image lookup', () => {
    const image = (src: string, rect: Partial<DOMRect>): HTMLImageElement => {
        const element = document.createElement('img')
        element.src = src
        element.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}), ...rect })
        document.body.append(element)
        return element
    }

    it('returns the viewport rectangle of exactly one visible match', () => {
        image('https://example.com/a.png', { left: 10, top: 20, right: 310, bottom: 220, width: 300, height: 200 })
        image('https://example.com/b.png', { left: 0, top: 0, right: 50, bottom: 50, width: 50, height: 50 })
        expect(readRegionImageRect('https://example.com/a.png')).toEqual({ x: 10, y: 20, width: 300, height: 200, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight })
    })

    it('gives up on hidden, off-screen, repeated or missing images', () => {
        image('https://example.com/hidden.png', {})
        image('https://example.com/off.png', { left: 10, top: window.innerHeight + 10, right: 110, bottom: window.innerHeight + 110, width: 100, height: 100 })
        image('https://example.com/twice.png', { left: 0, top: 0, right: 50, bottom: 50, width: 50, height: 50 })
        image('https://example.com/twice.png', { left: 60, top: 0, right: 110, bottom: 50, width: 50, height: 50 })
        for (const src of ['hidden', 'off', 'twice', 'none']) expect(readRegionImageRect(`https://example.com/${src}.png`)).toBeNull()
    })
})
