import { MAX_QUICK_CARD_OFFSET } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { anchorFromRect, CARD_MARGIN, clampToViewport, MAX_CARD_OFFSET, placeFromAnchor } from './card-position'

const viewport = { width: 1200, height: 800 }
const size = { width: 360, height: 240 }

describe('card geometry', () => {
    it('mirrors the contract offset limit', () => {
        expect(MAX_CARD_OFFSET).toBe(MAX_QUICK_CARD_OFFSET)
    })

    it.each([
        ['top-left', { left: 40, top: 30 }, { x: { edge: 'left', offset: 40 }, y: { edge: 'top', offset: 30 } }],
        ['top-right', { left: 800, top: 12 }, { x: { edge: 'right', offset: 40 }, y: { edge: 'top', offset: 12 } }],
        ['bottom-left', { left: 8, top: 500 }, { x: { edge: 'left', offset: 8 }, y: { edge: 'bottom', offset: 60 } }],
        ['bottom-right', { left: 832, top: 552 }, { x: { edge: 'right', offset: 8 }, y: { edge: 'bottom', offset: 8 } }],
    ])('anchors a %s card to its nearest edges and places it back at the same spot', (_, at, anchor) => {
        const rect = { ...at, ...size }
        expect(anchorFromRect(rect, viewport)).toEqual(anchor)
        expect(placeFromAnchor(anchorFromRect(rect, viewport), size, viewport)).toEqual({ x: at.left, y: at.top })
    })

    it('decides the edge by the card centre and keeps whole, bounded offsets', () => {
        // Centre exactly on the middle line counts as the right / bottom half.
        expect(anchorFromRect({ left: 420, top: 280, ...size }, viewport)).toEqual({ x: { edge: 'right', offset: 420 }, y: { edge: 'bottom', offset: 280 } })
        expect(anchorFromRect({ left: 10.4, top: 9.6, ...size }, viewport)).toEqual({ x: { edge: 'left', offset: 10 }, y: { edge: 'top', offset: 10 } })
        // Off-screen or huge values never leave the contract's range.
        expect(anchorFromRect({ left: -50, top: -20, ...size }, viewport)).toEqual({ x: { edge: 'left', offset: 0 }, y: { edge: 'top', offset: 0 } })
        expect(anchorFromRect({ left: 40_000, top: 40_000, ...size }, { width: 90_000, height: 90_000 })).toEqual({ x: { edge: 'left', offset: MAX_CARD_OFFSET }, y: { edge: 'top', offset: MAX_CARD_OFFSET } })
    })

    it('opens a bottom-right anchor in the same corner of a smaller window, growing upwards with the content', () => {
        const anchor = anchorFromRect({ left: 832, top: 552, ...size }, viewport)
        const small = { width: 700, height: 500 }
        expect(placeFromAnchor(anchor, size, small)).toEqual({ x: 332, y: 252 })
        expect(placeFromAnchor(anchor, { ...size, height: 400 }, small)).toEqual({ x: 332, y: 92 })
        expect(clampToViewport(placeFromAnchor(anchor, size, small), size, small)).toEqual({ x: 332, y: 252 })
    })

    it('keeps the card inside the viewport, and the title bar visible when the card is larger than it', () => {
        expect(clampToViewport({ x: 100, y: 100 }, size, viewport)).toEqual({ x: 100, y: 100 })
        expect(clampToViewport({ x: 1100, y: 700 }, size, viewport)).toEqual({ x: 1200 - CARD_MARGIN - 360, y: 800 - CARD_MARGIN - 240 })
        expect(clampToViewport({ x: -40, y: -40 }, size, viewport)).toEqual({ x: CARD_MARGIN, y: CARD_MARGIN })
        // A window narrower and shorter than the card: the top-left corner, where the title bar lives, wins.
        expect(clampToViewport({ x: 300, y: 300 }, size, { width: 320, height: 200 })).toEqual({ x: CARD_MARGIN, y: CARD_MARGIN })
        expect(clampToViewport(placeFromAnchor({ x: { edge: 'right', offset: 8 }, y: { edge: 'bottom', offset: 8 } }, size, { width: 320, height: 200 }), size, { width: 320, height: 200 })).toEqual({ x: CARD_MARGIN, y: CARD_MARGIN })
        expect(clampToViewport({ x: 10.6, y: 20.2 }, size, viewport)).toEqual({ x: 11, y: 20 })
    })

    it('preserves the right and bottom margins for fractional card dimensions', () => {
        const fractional = { width: 360.25, height: 240.375 }
        const point = clampToViewport({ x: 1100, y: 700 }, fractional, viewport)
        for (const gap of [viewport.width - point.x - fractional.width, viewport.height - point.y - fractional.height]) {
            expect(gap).toBeGreaterThanOrEqual(CARD_MARGIN)
            expect(gap).toBeLessThan(CARD_MARGIN + 1)
        }
    })

    it.each([1.0000000298023224, 0.9999999701976776])('keeps the exact margins when Chrome reports a scale of 1 as %s', ratio => {
        const narrow = { width: 305, height: 800 }, card = { width: 289, height: 240 }
        for (const x of [-50, 8, 5000]) expect(clampToViewport({ x, y: 5000 }, card, narrow, ratio).x).toBeCloseTo(CARD_MARGIN, 4)
        expect(clampToViewport({ x: 8, y: 5000 }, card, narrow, ratio).y).toBeCloseTo(800 - CARD_MARGIN - 240, 4)
    })

    it.each([1, 1.1, 1.25, 1.5, 2])('lands on whole device pixels at a scale of %s, also against every edge', ratio => {
        const fractional = { width: 360, height: 205.5 }
        for (const target of [{ x: 101, y: 89 }, { x: 33.3, y: 90 }, { x: -50, y: -50 }, { x: 5000, y: 5000 }]) {
            const point = clampToViewport(target, fractional, viewport, ratio)
            for (const value of [point.x * ratio, point.y * ratio]) expect(value).toBeCloseTo(Math.round(value), 6)
            expect(Math.min(point.x, point.y)).toBeGreaterThanOrEqual(CARD_MARGIN)
            expect(point.x + fractional.width).toBeLessThanOrEqual(viewport.width - CARD_MARGIN)
            expect(point.y + fractional.height).toBeLessThanOrEqual(viewport.height - CARD_MARGIN)
        }
    })
})
