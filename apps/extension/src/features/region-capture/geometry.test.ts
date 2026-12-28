import { describe, expect, it } from 'vitest'
import { placeCard, presetFromImageRect, toImagePoint, toViewportBox } from './geometry'

describe('area overlay geometry', () => {
    const image = { width: 2000, height: 1200 }
    const bounds = { left: 0, top: 0, width: 1000, height: 600 }

    it('converts between overlay CSS pixels and capture pixels by the displayed ratio', () => {
        expect(toImagePoint(image, bounds, 250, 150)).toEqual({ x: 500, y: 300 })
        expect(toImagePoint(image, { left: 10, top: 20, width: 500, height: 300 }, 60, 50)).toEqual({ x: 200, y: 120 })
        expect(toViewportBox(image, bounds, { x: 500, y: 300, width: 200, height: 100 })).toEqual({ left: 250, top: 150, width: 100, height: 50 })
    })

    it('turns the right-clicked image into its visible part in capture pixels', () => {
        const rect = { x: 100, y: 50, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 600 }
        expect(presetFromImageRect(image, rect)).toEqual({ x: 200, y: 100, width: 600, height: 400 })
        // Partly scrolled out: only the visible part, clamped to the capture.
        expect(presetFromImageRect(image, { ...rect, x: -100, y: 500, width: 300.4, height: 400 })).toEqual({ x: 0, y: 1000, width: 401, height: 200 })
        expect(presetFromImageRect(image, { ...rect, x: 900.5, y: 10, width: 400, height: 100 })).toEqual({ x: 1801, y: 20, width: 199, height: 200 })
    })

    it('falls back to free selection for tiny, invisible or broken image rectangles', () => {
        const rect = { x: 100, y: 50, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 600 }
        expect(presetFromImageRect(image, { ...rect, width: 10 })).toBeUndefined()
        expect(presetFromImageRect(image, { ...rect, x: 1200 })).toBeUndefined()
        expect(presetFromImageRect(image, { ...rect, y: Number.NaN })).toBeUndefined()
        expect(presetFromImageRect(image, { ...rect, viewportWidth: 0 })).toBeUndefined()
    })

    it('places the card right, left, below, then above the box, inside the viewport', () => {
        const viewport = { width: 1000, height: 600 }, card = { width: 300, height: 200 }
        expect(placeCard(viewport, { left: 100, top: 100, width: 200, height: 100 }, card)).toEqual({ x: 312, y: 100 })
        expect(placeCard(viewport, { left: 500, top: 450, width: 300, height: 100 }, card)).toEqual({ x: 188, y: 392 })
        expect(placeCard(viewport, { left: 100, top: 50, width: 850, height: 100 }, card)).toEqual({ x: 100, y: 162 })
        expect(placeCard(viewport, { left: 20, top: 300, width: 960, height: 200 }, card)).toEqual({ x: 20, y: 88 })
    })

    it('pins the card to the roomier edge when no side fits, as on narrow viewports', () => {
        const viewport = { width: 360, height: 640 }, card = { width: 344, height: 300 }
        expect(placeCard(viewport, { left: 10, top: 100, width: 340, height: 400 }, card)).toEqual({ x: 8, y: 332 })
        expect(placeCard(viewport, { left: 10, top: 300, width: 340, height: 330 }, card)).toEqual({ x: 8, y: 8 })
        // A card taller than the viewport still starts at the margin.
        expect(placeCard({ width: 360, height: 200 }, { left: 10, top: 10, width: 340, height: 180 }, card)).toEqual({ x: 8, y: 8 })
    })
})
