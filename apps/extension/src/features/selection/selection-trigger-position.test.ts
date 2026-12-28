import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { positionNearRect } from './position-near-rect'
import type * as PositionModule from './position-near-rect'
import { clampTriggerPosition, repositionSelectionTrigger } from './selection-trigger-position'
import type { SelectionSnapshot } from './selection-snapshot'

vi.mock('./position-near-rect', async importOriginal => ({ ...await importOriginal<typeof PositionModule>(), positionNearRect: vi.fn() }))

describe('clampTriggerPosition', () => {
    it('keeps fractional geometry and an exact eight-pixel margin on both axes', () => {
        const size = { width: 28.5, height: 32.25 }, viewport = { width: 128.75, height: 96.5 }
        expect(clampTriggerPosition({ x: 100.5, y: 70.25 }, size, viewport)).toEqual({ x: 92.25, y: 56.25 })
        expect(clampTriggerPosition({ x: 91.75, y: 55.5 }, size, viewport)).toEqual({ x: 91.75, y: 55.5 })
        expect(clampTriggerPosition({ x: 7.999, y: -0.25 }, size, viewport)).toEqual({ x: 8, y: 8 })
    })
    it('uses eight pixels at the exact fit boundary and prioritizes reachability when narrower', () => {
        expect(clampTriggerPosition({ x: 50, y: 50 }, { width: 28.5, height: 32 }, { width: 44.5, height: 48 })).toEqual({ x: 8, y: 8 })
        expect(clampTriggerPosition({ x: 50, y: -1 }, { width: 28.5, height: 32 }, { width: 44.499, height: 47.5 })).toEqual({ x: 44.499 - 28.5, y: 0 })
        expect(clampTriggerPosition({ x: 50, y: 50 }, { width: 28.5, height: 32 }, { width: 20, height: 24 })).toEqual({ x: 0, y: 0 })
    })
})

describe('repositionSelectionTrigger', () => {
    let host: HTMLElement
    const snapshot: SelectionSnapshot = { text: 'selected', rect: { left: 10, top: 20, right: 110, bottom: 36, width: 100, height: 16 }, capturedAt: 1 }
    beforeEach(() => {
        vi.mocked(positionNearRect).mockReset()
        host = document.createElement('div')
        host.getBoundingClientRect = () => new DOMRect(0, 0, 32.25, 32.25)
        document.body.append(host)
        Object.defineProperties(document.documentElement, { clientWidth: { configurable: true, value: 304 }, clientHeight: { configurable: true, value: 220 } })
    })
    afterEach(() => host.remove())

    it('bounds the measured button inside the content viewport rather than the scrollbar-inclusive window', async () => {
        vi.mocked(positionNearRect).mockResolvedValue({ x: 300.75, y: 220.25 })
        const failure = vi.fn()
        await repositionSelectionTrigger(snapshot, host, () => true, failure)
        expect(positionNearRect).toHaveBeenCalledWith(snapshot.rect, host, { placement: 'bottom-end', round: false })
        expect(host.style.getPropertyValue('--limid-x')).toBe('263.75px')
        expect(host.style.getPropertyValue('--limid-y')).toBe('179.75px')
        expect(failure).not.toHaveBeenCalled()
    })

    it('rejects an earlier position after a newer selection or appearance measurement wins', async () => {
        let finish!: (point: { x: number; y: number }) => void
        vi.mocked(positionNearRect).mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce({ x: 90.5, y: 80.25 })
        let current = true
        const old = repositionSelectionTrigger(snapshot, host, () => current, vi.fn())
        current = false
        await repositionSelectionTrigger({ ...snapshot, text: 'new' }, host, () => true, vi.fn())
        finish({ x: 10, y: 20 }); await old
        expect(host.style.getPropertyValue('--limid-x')).toBe('90.5px')
        expect(host.style.getPropertyValue('--limid-y')).toBe('80.25px')
    })

    it('ignores a late position or rejection after hide/unmount/context retirement', async () => {
        for (const fails of [false, true]) {
            let resolve!: (point: { x: number; y: number }) => void, reject!: (error: Error) => void
            vi.mocked(positionNearRect).mockReturnValueOnce(new Promise((done, fail) => { resolve = done; reject = fail }))
            let current = true
            const failure = vi.fn(), pending = repositionSelectionTrigger(snapshot, host, () => current, failure)
            current = false
            if (fails) reject(new Error('retired position')); else resolve({ x: 10, y: 20 })
            await pending
            expect(failure).not.toHaveBeenCalled()
            expect(host.style.getPropertyValue('--limid-x')).toBe('')
        }
    })

    it('clears a current failure once and permits the next selection to recover', async () => {
        const failure = vi.fn()
        vi.mocked(positionNearRect).mockRejectedValueOnce(new Error('position unavailable')).mockResolvedValueOnce({ x: 40.25, y: 60.5 })
        await expect(repositionSelectionTrigger(snapshot, host, () => true, failure)).resolves.toBeUndefined()
        expect(failure).toHaveBeenCalledOnce()
        await repositionSelectionTrigger(snapshot, host, () => true, failure)
        expect(host.style.getPropertyValue('--limid-x')).toBe('40.25px')
        expect(failure).toHaveBeenCalledOnce()
    })
})
