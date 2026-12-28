import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyHostPosition, positionNearRect } from './position-near-rect'
import type { SelectionRect } from './selection-snapshot'

let floating: HTMLDivElement

function rect(left: number, top: number, width = 100, height = 20): SelectionRect {
    return { left, top, right: left + width, bottom: top + height, width, height }
}

beforeEach(() => {
    Object.assign(window, { innerWidth: 1000, innerHeight: 800 })
    document.documentElement.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1000 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })
    floating = document.createElement('div')
    // jsdom has no layout: give the card the size Floating UI measures (computed style and offset box).
    Object.assign(floating.style, { position: 'fixed', width: '200px', height: '100px' })
    Object.defineProperties(floating, { offsetWidth: { value: 200 }, offsetHeight: { value: 100 } })
    floating.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
    document.body.append(floating)
})

afterEach(() => floating.remove())

describe('positionNearRect', () => {
    it('bottom-start: aligned to the left edge, one gap below the selection', async () => {
        expect(await positionNearRect(rect(100, 100), floating, { placement: 'bottom-start', gap: 8 })).toEqual({ x: 100, y: 128 })
    })

    it('bottom-end: aligned to the right edge with the default gap', async () => {
        expect(await positionNearRect(rect(300, 100), floating, { placement: 'bottom-end' })).toEqual({ x: 200, y: 126 })
    })

    it('flips above a selection near the bottom of the viewport', async () => {
        const { y } = await positionNearRect(rect(100, 760), floating, { placement: 'bottom-start', gap: 8 })
        expect(y).toBe(760 - 8 - 100)
    })

    it('shifts back inside the viewport padding near the right edge', async () => {
        const { x } = await positionNearRect(rect(950, 100, 40), floating, { placement: 'bottom-start', padding: 8 })
        expect(x).toBeLessThan(950)
        expect(x + 200).toBeLessThanOrEqual(1000 - 8)
    })

    it('rounds to whole pixels', async () => {
        const { x, y } = await positionNearRect(rect(100.4, 100.6), floating, { placement: 'bottom-start', gap: 8 })
        expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true)
    })

    it('lets the trigger preserve fractional coordinates without changing the default for cards', async () => {
        expect(await positionNearRect(rect(100.25, 100.5), floating, { placement: 'bottom-start', gap: 8, round: false })).toEqual({ x: 100.25, y: 128.5 })
    })
})

describe('applyHostPosition', () => {
    it('writes the coordinates as CSS variables', () => {
        applyHostPosition(floating, 12, 34)
        expect(floating.style.getPropertyValue('--limid-x')).toBe('12px')
        expect(floating.style.getPropertyValue('--limid-y')).toBe('34px')
    })
})
