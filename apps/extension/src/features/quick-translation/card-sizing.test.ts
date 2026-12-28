import { describe, expect, it } from 'vitest'
import { clampToViewport } from './card-position'
import { cardSizeBounds, createCardSizing, dragCardSize, resolveCardSize, stepCardSize } from './card-sizing'

const desktop = cardSizeBounds({ width: 1280, height: 720 }, 100)

describe('card-local dimensions', () => {
    it('starts with each layout default and an automatic height', () => {
        const sizing = createCardSizing()
        expect(resolveCardSize('standard', sizing.get('standard'), desktop)).toEqual({ width: 360 })
        expect(resolveCardSize('compact', sizing.get('compact'), desktop)).toEqual({ width: 300 })
    })

    it('changes one axis and resets only the current layout', () => {
        const sizing = createCardSizing()
        sizing.set('standard', stepCardSize({}, { width: 360, height: 200 }, 'width', 16, desktop))
        expect(sizing.get('standard')).toEqual({ width: 376 })
        sizing.set('compact', { width: 320, height: 160 })
        sizing.set('standard', stepCardSize(sizing.get('standard'), { width: 376, height: 200 }, 'height', 64, desktop))
        expect(sizing.get('standard')).toEqual({ width: 376, height: 264 })
        sizing.reset('standard')
        expect(sizing.get('standard')).toEqual({})
        expect(sizing.get('compact')).toEqual({ width: 320, height: 160 })
        expect(createCardSizing().get('compact')).toEqual({})
    })

    it('keeps the preferred dimensions through a temporary viewport clamp', () => {
        const preference = { width: 600.25, height: 500.5 }
        const small = cardSizeBounds({ width: 320, height: 240 }, 130.75)
        expect(resolveCardSize('standard', preference, small)).toEqual({ width: 304, height: 224 })
        expect(resolveCardSize('standard', preference, desktop)).toEqual(preference)
        const changed = stepCardSize(preference, { width: 304, height: 224 }, 'width', -16, small)
        expect(resolveCardSize('standard', changed, desktop)).toEqual({ width: 300, height: 500.5 })
    })

    it.each(['compact', 'standard'] as const)('clamps %s only at the actual manual limits', layout => {
        const minimum = { width: 300, height: 156 }
        expect(resolveCardSize(layout, { width: 299.75, height: 155.75 }, desktop)).toEqual(minimum)
        expect(resolveCardSize(layout, minimum, desktop)).toEqual(minimum)
        const above = { width: 300.25, height: 156.25 }
        expect(resolveCardSize(layout, above, desktop)).toEqual(above)
        const bounds = cardSizeBounds({ width: 315.75, height: 171.5 }, 100)
        expect(resolveCardSize(layout, minimum, bounds)).toEqual({ width: 299.75, height: 155.5 })
        expect(stepCardSize(minimum, minimum, 'width', -16, desktop)).toBe(minimum)
        expect(stepCardSize(minimum, minimum, 'height', -16, desktop)).toBe(minimum)
    })

    it('makes room for the actual frame, and yields nominal minimums to a smaller viewport', () => {
        expect(cardSizeBounds({ width: 1000, height: 700 }, 160.5).minHeight).toBe(160.5)
        expect(cardSizeBounds({ width: 1000, height: 700 }, 100, 19.5).minHeight).toBe(175.5)
        expect(cardSizeBounds({ width: 1000, height: 180 }, 160.5, 19.5).minHeight).toBe(164)
        const tiny = cardSizeBounds({ width: 220.5, height: 110.25 }, 160.5)
        expect(resolveCardSize('standard', { width: 300, height: 156 }, tiny)).toEqual({ width: 204.5, height: 94.25 })
    })

    it('never grows a natural short card when decreasing its height', () => {
        const preference = { width: 300 }
        expect(stepCardSize(preference, { width: 300, height: 100 }, 'height', -16, desktop)).toBe(preference)
        expect(stepCardSize(preference, { width: 300, height: 100 }, 'height', 16, desktop)).toEqual({ width: 300, height: 156 })
        expect(stepCardSize({}, { width: 360, height: 180 }, 'height', -64, desktop)).toEqual({ height: 156 })
    })

    it('uses the scrollbar-free fractional containing block without rounding past an edge', () => {
        const viewport = { width: Math.min(320, 311.75), height: 240.625 }
        const size = resolveCardSize('standard', { width: 1000, height: 1000 }, cardSizeBounds(viewport, 140))
        expect(size).toEqual({ width: 295.75, height: 224.625 })
        const point = clampToViewport({ x: 18.5, y: 18.75 }, { width: size.width, height: size.height! }, viewport)
        expect(point).toEqual({ x: 8, y: 8 })
        expect(point.x + size.width).toBe(viewport.width - 8)
        expect(point.y + size.height!).toBe(viewport.height - 8)
    })

    it('calculates every drag from its press, including an excursion past a boundary', () => {
        const start = { width: 360.25, height: 200.5 }
        expect(dragCardSize(start, { width: 2000, height: -2000 }, desktop)).toEqual({ width: 1264, height: 156 })
        expect(dragCardSize(start, { width: 16.5, height: 32.25 }, desktop)).toEqual({ width: 376.75, height: 232.75 })
        expect(dragCardSize(start, { width: -2000, height: 2000 }, desktop)).toEqual({ width: 300, height: 704 })
    })
})
