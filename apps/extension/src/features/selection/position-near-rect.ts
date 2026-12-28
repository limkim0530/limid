import { computePosition, flip, offset, shift } from '@floating-ui/dom'
import type { SelectionRect } from './selection-snapshot'

/**
 * Position a fixed-strategy element next to a viewport rect. Shared by the
 * trigger and the Quick UI card. Returns viewport coordinates.
 */
export async function positionNearRect(
    rect: SelectionRect,
    floating: HTMLElement,
    options: { placement: 'bottom-end' | 'bottom-start'; gap?: number; padding?: number; round?: boolean }
): Promise<{ x: number; y: number }> {
    const reference = {
        getBoundingClientRect: () => ({
            x: rect.left,
            y: rect.top,
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
        }),
    }
    const { x, y } = await computePosition(reference, floating, {
        strategy: 'fixed',
        placement: options.placement,
        middleware: [offset(options.gap ?? 6), flip(), shift({ padding: options.padding ?? 8 })],
    })
    return options.round === false ? { x, y } : { x: Math.round(x), y: Math.round(y) }
}

/** Apply fixed viewport coordinates through CSS variables so `!important` host rules can consume them. */
export function applyHostPosition(host: HTMLElement, x: number, y: number): void {
    host.style.setProperty('--limid-x', `${x}px`)
    host.style.setProperty('--limid-y', `${y}px`)
}
