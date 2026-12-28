/** Card-local preferences survive temporary viewport clamps, never a closed card. */
export type SizingLayout = 'standard' | 'compact'
export interface CardDimensions { width: number; height: number }
export interface SizePreference { width?: number; height?: number }
export interface SizeBounds { minWidth: number; minHeight: number; maxWidth: number; maxHeight: number }
export type SizeAxis = 'width' | 'height'

/** `noteHeight` is a line outside the scrolling text, so it adds to the smallest card instead of covering the text. */
export function cardSizeBounds(viewport: CardDimensions, frameworkHeight: number, noteHeight = 0): SizeBounds {
    const maxWidth = Math.max(0, viewport.width - 16), maxHeight = Math.max(0, viewport.height - 16)
    return { minWidth: Math.min(300, maxWidth), minHeight: Math.min(Math.max(156, frameworkHeight) + noteHeight, maxHeight), maxWidth, maxHeight }
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))
const limit = (value: number, axis: SizeAxis, bounds: SizeBounds) => axis === 'width' ? clamp(value, bounds.minWidth, bounds.maxWidth) : clamp(value, bounds.minHeight, bounds.maxHeight)

export function resolveCardSize(layout: SizingLayout, preference: SizePreference, bounds: SizeBounds): SizePreference & { width: number } {
    return { width: limit(preference.width ?? (layout === 'compact' ? 300 : 360), 'width', bounds), ...(preference.height === undefined ? {} : { height: limit(preference.height, 'height', bounds) }) }
}

/** A smaller natural height must not grow when the user presses decrease. */
export function stepCardSize(preference: SizePreference, measured: CardDimensions, axis: SizeAxis, delta: number, bounds: SizeBounds): SizePreference {
    const next = limit(measured[axis] + delta, axis, bounds)
    if (delta < 0 && next >= measured[axis] || delta > 0 && next <= measured[axis]) return preference
    return { ...preference, [axis]: next }
}

/** Always calculate from the pointer press, including after crossing and returning from an edge. */
export function dragCardSize(start: CardDimensions, delta: CardDimensions, bounds: SizeBounds): Required<SizePreference> {
    return { width: limit(start.width + delta.width, 'width', bounds), height: limit(start.height + delta.height, 'height', bounds) }
}

export function createCardSizing() {
    const preferences: Record<SizingLayout, SizePreference> = { standard: {}, compact: {} }
    return {
        get: (layout: SizingLayout) => preferences[layout],
        set: (layout: SizingLayout, size: SizePreference) => { preferences[layout] = size },
        reset: (layout: SizingLayout) => { preferences[layout] = {} },
    }
}
