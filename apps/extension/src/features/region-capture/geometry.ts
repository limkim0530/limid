import { valid, type Point, type Region, type Size } from '../ocr/image'

/** A rectangle in CSS pixels of the overlay viewport. */
export interface Box {
    left: number
    top: number
    width: number
    height: number
}

/** The right-clicked image in CSS pixels of the frozen viewport (`region-capture.session.imageRect`). */
export interface ImageRect {
    x: number
    y: number
    width: number
    height: number
    viewportWidth: number
    viewportHeight: number
}

/**
 * CSS point inside the stretched frozen image → image pixels. The image fills the overlay, so
 * the ratio is image size over displayed size; no separate devicePixelRatio factor.
 */
export function toImagePoint(image: Size, bounds: Box, clientX: number, clientY: number): Point {
    return {
        x: (clientX - bounds.left) / bounds.width * image.width,
        y: (clientY - bounds.top) / bounds.height * image.height,
    }
}

/** Image-pixel region → CSS box inside the displayed image. */
export function toViewportBox(image: Size, bounds: Box, region: Region): Box {
    const scaleX = bounds.width / image.width, scaleY = bounds.height / image.height
    return { left: bounds.left + region.x * scaleX, top: bounds.top + region.y * scaleY, width: region.width * scaleX, height: region.height * scaleY }
}

/**
 * The right-clicked image as a preset selection: its visible part in image pixels, rounded outward and
 * clamped to the capture. Undefined when the visible part is under the minimum size.
 */
export function presetFromImageRect(image: Size, rect: ImageRect): Region | undefined {
    const values = [rect.x, rect.y, rect.width, rect.height, rect.viewportWidth, rect.viewportHeight]
    if (!values.every(Number.isFinite) || rect.viewportWidth <= 0 || rect.viewportHeight <= 0) return undefined
    const scaleX = image.width / rect.viewportWidth, scaleY = image.height / rect.viewportHeight
    const left = Math.max(0, Math.floor(Math.max(0, rect.x) * scaleX))
    const top = Math.max(0, Math.floor(Math.max(0, rect.y) * scaleY))
    const right = Math.min(image.width, Math.ceil(Math.min(rect.viewportWidth, rect.x + rect.width) * scaleX))
    const bottom = Math.min(image.height, Math.ceil(Math.min(rect.viewportHeight, rect.y + rect.height) * scaleY))
    const region = { x: left, y: top, width: right - left, height: bottom - top }
    return valid(region, image) ? region : undefined
}

export const CARD_GAP = 12
export const CARD_MARGIN = 8

/**
 * Where the result card goes: right of the box, then left, below, above; always inside the
 * viewport. When no side has room the card is pinned to the roomier vertical edge.
 */
export function placeCard(viewport: Size, box: Box, card: Size, gap = CARD_GAP, margin = CARD_MARGIN): Point {
    const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, Math.max(low, high)))
    const alongY = clamp(box.top, margin, viewport.height - card.height - margin)
    const alongX = clamp(box.left, margin, viewport.width - card.width - margin)
    const right = box.left + box.width + gap
    if (right + card.width <= viewport.width - margin) return { x: right, y: alongY }
    const left = box.left - gap - card.width
    if (left >= margin) return { x: left, y: alongY }
    const below = box.top + box.height + gap
    if (below + card.height <= viewport.height - margin) return { x: alongX, y: below }
    const above = box.top - gap - card.height
    if (above >= margin) return { x: alongX, y: above }
    const roomBelow = viewport.height - (box.top + box.height), roomAbove = box.top
    return { x: alongX, y: roomBelow >= roomAbove ? clamp(viewport.height - card.height - margin, margin, Infinity) : margin }
}
