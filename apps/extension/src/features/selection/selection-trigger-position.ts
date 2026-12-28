import { applyHostPosition, positionNearRect } from './position-near-rect'
import { isPointerRect, selectionTriggerAnchor, type SelectionSnapshot } from './selection-snapshot'

/** Final trigger-only bounds: preserve fractions and exclude scrollbars from the available viewport. */
export function clampTriggerPosition(
    point: { x: number; y: number },
    size: { width: number; height: number },
    viewport: { width: number; height: number },
): { x: number; y: number } {
    const clamp = (value: number, extent: number, available: number): number => {
        const padding = available >= extent + 16 ? 8 : 0
        return Math.min(Math.max(value, padding), Math.max(padding, available - extent - padding))
    }
    return { x: clamp(point.x, size.width, viewport.width), y: clamp(point.y, size.height, viewport.height) }
}

/** The caller owns the ticket and original snapshot identity, including during appearance remeasurement. */
export async function repositionSelectionTrigger(
    snapshot: SelectionSnapshot,
    host: HTMLElement,
    current: () => boolean,
    onFailure: () => void,
): Promise<void> {
    try {
        const anchor = selectionTriggerAnchor(snapshot)
        const point = await positionNearRect(anchor, host, { placement: isPointerRect(anchor) ? 'bottom-start' : 'bottom-end', round: false })
        if (!current()) return
        const doc = host.ownerDocument, view = doc.defaultView
        const width = doc.documentElement.clientWidth, height = doc.documentElement.clientHeight
        const { x, y } = clampTriggerPosition(point, host.getBoundingClientRect(), {
            width: width > 0 ? width : view?.innerWidth ?? 0,
            height: height > 0 ? height : view?.innerHeight ?? 0,
        })
        applyHostPosition(host, x, y)
    } catch {
        if (current()) onFailure()
    }
}
