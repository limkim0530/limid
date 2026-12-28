import { afterEach, describe, expect, it, vi } from 'vitest'
import { resizeRegion, crop, decode, moveRegion, outputSize, regionFromPoints, valid } from './image'

const size = { width: 100, height: 200 }
const region = { x: 5, y: 6, width: 40, height: 50 }
const bitmap = () => ({ ...size, close: vi.fn() })
function input(data: number[], type = 'image/png') {
    const bytes = new Uint8Array(data)
    return { size: data.length, type, arrayBuffer: async () => bytes.buffer } as File
}
function png(width: number, height: number) {
    const dimensions = new DataView(new ArrayBuffer(8))
    dimensions.setUint32(0, width)
    dimensions.setUint32(4, height)
    return input([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
        ...new Uint8Array(dimensions.buffer), 73, 69, 78, 68, 0, 0, 0, 0])
}
afterEach(() => { vi.unstubAllGlobals() })

describe('image preflight and lifetime', () => {
    it('rejects size, signature, truncated segments and dimensions before decode', async () => {
        const create = vi.fn()
        vi.stubGlobal('createImageBitmap', create)
        const read = vi.fn()
        const large = { size: 10 * 1024 ** 2 + 1, arrayBuffer: read } as unknown as File
        for (const file of [large, input([1, 2]), input([255, 216, 255, 192, 255, 255, 255, 217], 'image/jpeg'),
            input([255, 216, 255, 192, 0, 8, 8, 0, 1, 0, 5, 0, 255, 217]),
            png(8193, 1), png(0, 4), png(29, 30), png(30, 29), png(4001, 4000)]) {
            await expect(decode(file, new AbortController().signal)).rejects.toThrow()
        }
        expect(read).not.toHaveBeenCalled()
        expect(create).not.toHaveBeenCalled()
    })
    it('uses decoded orientation and rejects mismatched or corrupt pixels', async () => {
        const image = bitmap()
        const create = vi.fn().mockResolvedValueOnce(image).mockResolvedValueOnce(image).mockRejectedValueOnce(Error())
        vi.stubGlobal('createImageBitmap', create)
        const jpeg = input([255, 216, 255, 224, 0, 2, 255, 194, 0, 8, 8, 0, 100, 0, 200, 0, 255, 217], 'image/jpeg')
        const signal = new AbortController().signal
        expect(await decode(jpeg, signal)).toBe(image)
        expect(create).toHaveBeenCalledWith(jpeg, { imageOrientation: 'from-image' })
        await expect(decode(png(300, 200), signal)).rejects.toThrow()
        expect(image.close).toHaveBeenCalledOnce()
        await expect(decode(png(100, 200), signal)).rejects.toThrow()
    })
    it('releases a bitmap that arrives after replacement', async () => {
        const task = new AbortController(), image = bitmap()
        vi.stubGlobal('createImageBitmap', () => { task.abort(); return Promise.resolve(image) })
        await expect(decode(png(100, 200), task.signal)).rejects.toThrow()
        expect(image.close).toHaveBeenCalledOnce()
    })
})

describe('selected pixels', () => {
    it('resizes all four corners with a fixed opposite corner, clamps and rounds natural pixels', () => {
        expect(resizeRegion(size, region, 'top-left', 2.4, -3.6)).toEqual({ x: 7, y: 2, width: 38, height: 54 })
        expect(resizeRegion(size, region, 'top-right', 2.4, -3.6)).toEqual({ x: 5, y: 2, width: 42, height: 54 })
        expect(resizeRegion(size, region, 'bottom-left', 2.4, -3.6)).toEqual({ x: 7, y: 6, width: 38, height: 46 })
        expect(resizeRegion(size, region, 'bottom-right', 2.4, -3.6)).toEqual({ x: 5, y: 6, width: 42, height: 46 })
        expect(resizeRegion(size, region, 'top-left', 200, 200)).toEqual({ x: 15, y: 26, width: 30, height: 30 })
        expect(resizeRegion(size, region, 'bottom-right', -200, -200)).toEqual({ x: 5, y: 6, width: 30, height: 30 })
        expect(resizeRegion(size, region, 'top-left', -200, -200)).toEqual({ x: 0, y: 0, width: 45, height: 56 })
        expect(resizeRegion(size, region, 'bottom-right', 200, 200)).toEqual({ x: 5, y: 6, width: 95, height: 194 })
        expect(valid({ ...region, width: 29 }, size)).toBe(false)
        expect(valid({ ...region, width: 30, height: 30 }, size)).toBe(true)
    })
    it('moves one edge only and keeps the minimum edge', () => {
        expect(resizeRegion(size, region, 'top', 9, -3.6)).toEqual({ x: 5, y: 2, width: 40, height: 54 })
        expect(resizeRegion(size, region, 'right', 2.4, 9)).toEqual({ x: 5, y: 6, width: 42, height: 50 })
        expect(resizeRegion(size, region, 'bottom', -9, 400)).toEqual({ x: 5, y: 6, width: 40, height: 194 })
        expect(resizeRegion(size, region, 'left', 200, 0)).toEqual({ x: 15, y: 6, width: 30, height: 50 })
    })
    it('moves the whole region without resizing and clamps it inside the image', () => {
        expect(moveRegion(size, region, 2.4, -3.6)).toEqual({ x: 7, y: 2, width: 40, height: 50 })
        expect(moveRegion(size, region, -200, -200)).toEqual({ x: 0, y: 0, width: 40, height: 50 })
        expect(moveRegion(size, region, 200, 400)).toEqual({ x: 60, y: 150, width: 40, height: 50 })
        expect(() => moveRegion(size, { ...region, width: 10 }, 1, 1)).toThrow()
    })
    it('draws a normalised box between two points and refuses one under the minimum', () => {
        expect(regionFromPoints(size, { x: 50.4, y: 80 }, { x: 10, y: 20.6 })).toEqual({ x: 10, y: 21, width: 40, height: 59 })
        expect(regionFromPoints(size, { x: -20, y: -20 }, { x: 500, y: 500 })).toEqual({ x: 0, y: 0, width: 100, height: 200 })
        expect(regionFromPoints(size, { x: 10, y: 10 }, { x: 39, y: 80 })).toBeUndefined()
        expect(regionFromPoints(size, { x: 10, y: 10 }, { x: 10, y: 10 })).toBeUndefined()
    })
    it('bounds the scaled area', () => {
        expect(outputSize(region, 2)).toEqual({ width: 80, height: 100 })
        expect(outputSize(region, 1)).toEqual({ width: 40, height: 50 })
        expect(outputSize({ width: 4000, height: 4000 }, 2)).toEqual({ width: 2000, height: 2000 })
        const { width, height } = outputSize({ width: 8192, height: 1800 }, 1)
        expect(width * height).toBeLessThanOrEqual(4_000_000)
        expect(Math.abs(width / height - 8192 / 1800)).toBeLessThan(.01)
    })
    it('composites on white and clips before resampling', () => {
        const calls: unknown[] = []
        class Canvas {
            constructor(public width: number, public height: number) {}
            getContext() {
                return {
                    fillStyle: '',
                    fillRect(...args: number[]) { calls.push([this.fillStyle, ...args]) },
                    drawImage: (...args: unknown[]) => { calls.push([this.width, this.height, ...args]) },
                }
            }
        }
        vi.stubGlobal('OffscreenCanvas', Canvas)
        const image = bitmap()
        crop(image, region, { width: 80, height: 100 })
        expect(calls).toEqual([['white', 0, 0, 40, 50], [40, 50, image, -5, -6], [80, 100, expect.any(Canvas), 0, 0, 80, 100]])
        calls.length = 0
        crop(image, region, { width: 40, height: 50 })
        expect(calls).toEqual([['white', 0, 0, 40, 50], [40, 50, image, -5, -6]])
    })
})
