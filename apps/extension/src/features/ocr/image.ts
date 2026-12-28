export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export type Region = Size & Point
export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
/** Corners and edges; an edge moves one side only. */
export type Handle = Corner | 'top' | 'right' | 'bottom' | 'left'
export const MIN_REGION_EDGE = 30

function checkSize({ width, height }: Size) {
    if (width < MIN_REGION_EDGE || height < MIN_REGION_EDGE || width > 8192 || height > 8192 || width * height > 16_000_000) throw Error()
}

function header(bytes: DataView, type: string): Size {
    if (type === 'image/png' && bytes.getUint32(0) === 0x89504e47 && bytes.getUint32(4) === 0x0d0a1a0a
        && bytes.getUint32(8) === 13 && bytes.getUint32(12) === 0x49484452
        && bytes.getUint32(bytes.byteLength - 8) === 0x49454e44) {
        return { width: bytes.getUint32(16), height: bytes.getUint32(20) }
    }
    if (type === 'image/jpeg' && bytes.getUint16(0) === 0xffd8 && bytes.getUint16(bytes.byteLength - 2) === 0xffd9) {
        let i = 2
        while (bytes.getUint8(i++) === 255) {
            while (bytes.getUint8(i) === 255) i++
            const marker = bytes.getUint8(i++)
            const length = bytes.getUint16(i)
            if (length < 2 || marker === 0xda || i + length > bytes.byteLength) break
            if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
                return { width: bytes.getUint16(i + 5), height: bytes.getUint16(i + 3) }
            }
            i += length
        }
    }
    throw Error()
}

export async function decode(file: File, signal: AbortSignal) {
    if (file.size > 10 * 1024 ** 2) throw Error()
    const size = header(new DataView(await file.arrayBuffer()), file.type)
    checkSize(size)
    signal.throwIfAborted()
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' })
    try {
        signal.throwIfAborted()
        checkSize(image)
        if (!(size.width === image.width && size.height === image.height
            || size.height === image.width && size.width === image.height)) throw Error()
        return image
    } catch (error) {
        image.close()
        throw error
    }
}

export function valid(region: Region, image: Size) {
    const { x, y, width, height } = region
    return [x, y, width, height].every(Number.isInteger) && x >= 0 && y >= 0 && width >= MIN_REGION_EDGE && height >= MIN_REGION_EDGE
        && x + width <= image.width && y + height <= image.height
}

/** Move one corner or edge in natural pixels; keep the opposite side fixed. */
export function resizeRegion(image: Size, region: Region, corner: Handle, dx: number, dy: number): Region {
    if (!valid(region, image)) throw Error()
    const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(Math.round(value), high))
    const left = corner.endsWith('left') ? clamp(region.x + dx, 0, region.x + region.width - MIN_REGION_EDGE) : region.x
    const top = corner.startsWith('top') ? clamp(region.y + dy, 0, region.y + region.height - MIN_REGION_EDGE) : region.y
    const right = corner.endsWith('right') ? clamp(region.x + region.width + dx, region.x + MIN_REGION_EDGE, image.width) : region.x + region.width
    const bottom = corner.startsWith('bottom') ? clamp(region.y + region.height + dy, region.y + MIN_REGION_EDGE, image.height) : region.y + region.height
    return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Move the whole region in natural pixels, keeping its size and staying inside the image. */
export function moveRegion(image: Size, region: Region, dx: number, dy: number): Region {
    if (!valid(region, image)) throw Error()
    const x = Math.max(0, Math.min(Math.round(region.x + dx), image.width - region.width))
    const y = Math.max(0, Math.min(Math.round(region.y + dy), image.height - region.height))
    return { x, y, width: region.width, height: region.height }
}

/** The box between two dragged points, clamped to the image; undefined while it is under the minimum size. */
export function regionFromPoints(image: Size, from: Point, to: Point): Region | undefined {
    const clamp = (value: number, high: number) => Math.max(0, Math.min(Math.round(value), high))
    const left = Math.min(clamp(from.x, image.width), clamp(to.x, image.width)), right = Math.max(clamp(from.x, image.width), clamp(to.x, image.width))
    const top = Math.min(clamp(from.y, image.height), clamp(to.y, image.height)), bottom = Math.max(clamp(from.y, image.height), clamp(to.y, image.height))
    const region = { x: left, y: top, width: right - left, height: bottom - top }
    return valid(region, image) ? region : undefined
}

/** At most 4 million pixels. Small selections grow by `enlarge`: that helps local recognition only. */
export function outputSize({ width, height }: Size, enlarge: number): Size {
    const scale = Math.min(width <= 1000 && height <= 1000 ? enlarge : 1, Math.sqrt(4_000_000 / (width * height)))
    return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}

/** The selection on white, drawn at `size`. */
export function crop(image: ImageBitmap, region: Region, size: Size) {
    if (!valid(region, image)) throw Error()
    const { x, y, width, height } = region
    // Isolate at native resolution before any interpolation.
    const exact = new OffscreenCanvas(width, height)
    const context = exact.getContext('2d')
    if (!context) throw Error()
    context.fillStyle = 'white'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, -x, -y)
    if (size.width === width && size.height === height) return exact
    const scaled = new OffscreenCanvas(size.width, size.height)
    const target = scaled.getContext('2d')
    if (!target) throw Error()
    target.imageSmoothingQuality = 'high'
    target.drawImage(exact, 0, 0, size.width, size.height)
    exact.width = 0
    return scaled
}
