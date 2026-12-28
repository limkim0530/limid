import type { QuickCardPosition } from '@limid/contracts'

/**
 * Selection card geometry: the edge anchor the Quick UI remembers after a drag,
 * the point it opens at from that anchor, and keeping the card inside the
 * viewport. Pure functions over viewport numbers, no DOM; the Content Kernel
 * never bundles this module.
 */
export interface CardRect { left: number; top: number; width: number; height: number }
export interface CardSize { width: number; height: number }
export interface Viewport { width: number; height: number }
export interface CardPoint { x: number; y: number }

/** Space kept between the card and the viewport edges. */
export const CARD_MARGIN = 8
/** Mirrors `MAX_QUICK_CARD_OFFSET`; the Quick UI imports only types from contracts, a test asserts both agree. */
export const MAX_CARD_OFFSET = 10_000

function offset(value: number): number {
    return Math.min(MAX_CARD_OFFSET, Math.max(0, Math.round(value)))
}

/** The nearest horizontal and vertical edge, decided by the card's centre, with the distance from each in whole pixels. */
export function anchorFromRect(rect: CardRect, viewport: Viewport): QuickCardPosition {
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    return {
        x: centerX < viewport.width / 2 ? { edge: 'left', offset: offset(rect.left) } : { edge: 'right', offset: offset(viewport.width - rect.left - rect.width) },
        y: centerY < viewport.height / 2 ? { edge: 'top', offset: offset(rect.top) } : { edge: 'bottom', offset: offset(viewport.height - rect.top - rect.height) },
    }
}

/** Where a card of `size` opens for `anchor`; a bottom-anchored card grows upwards. Not clamped yet. */
export function placeFromAnchor(anchor: QuickCardPosition, size: CardSize, viewport: Viewport): CardPoint {
    return {
        x: anchor.x.edge === 'left' ? anchor.x.offset : viewport.width - anchor.x.offset - size.width,
        y: anchor.y.edge === 'top' ? anchor.y.offset : viewport.height - anchor.y.offset - size.height,
    }
}

/** Chrome reports a scale of 1 as 1.0000000298 in some windows; that alone must not round a margin up to the next pixel. */
const RATIO_NOISE = 0.001

/**
 * Keeps the card inside the viewport. The right and bottom edges are applied first and the left and top edges last, so a
 * card larger than the viewport keeps its title bar (drag handle, pin and close) on screen.
 * The point lands on whole device pixels: at 125% or 150% scaling a card moved to half a pixel keeps its text drawn for the
 * old place until something repaints it, and the text then jumps under the pointer. Rounding inwards at the edges keeps the
 * margins for fractional card sizes.
 */
export function clampToViewport(point: CardPoint, size: CardSize, viewport: Viewport, pixelRatio = 1): CardPoint {
    const place = (value: number, length: number, available: number): number => Math.max(
        Math.ceil(CARD_MARGIN * pixelRatio - RATIO_NOISE),
        Math.min(Math.round(value * pixelRatio), Math.floor((available - CARD_MARGIN - length) * pixelRatio + RATIO_NOISE)),
    ) / pixelRatio
    return { x: place(point.x, size.width, viewport.width), y: place(point.y, size.height, viewport.height) }
}
