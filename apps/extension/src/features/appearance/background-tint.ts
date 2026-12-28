import { BLACK, WHITE, contrast, deriveAccentPalette, hex, mix, rgb } from './accent-colors'
import { DEFAULT_ACCENT_COLORS, matchedTint } from './theme-presets'

/**
 * The page behind secondary text where the two glows of `surface.css` make it hardest to read: how much of the tint is in
 * the canvas and in its glow, and how much of the accent glow reaches the same place on a narrow page.
 */
const PAGES = {
    light: { muted: rgb('#525f75'), canvas: rgb('#ebedf2'), wash: .07, tint: .28, accent: .065, end: WHITE },
    dark: { muted: rgb('#a5b0c2'), canvas: rgb('#13161f'), wash: 0, tint: .06, accent: .17, end: BLACK },
} as const

/** A tint that would hide secondary text moves toward the page color until that text keeps 4.5:1. */
export function readableTint(theme: keyof typeof PAGES, tint: string, accentColor: string | null): string {
    const page = PAGES[theme], source = rgb(tint)
    const accent = rgb((accentColor === null ? DEFAULT_ACCENT_COLORS : deriveAccentPalette(accentColor))[theme].accent)
    for (let step = 0; step < 100; step += 1) {
        const color = mix(source, page.end, step / 100)
        const behind = mix(mix(mix(page.canvas, color, page.wash), color, page.tint), accent, page.accent)
        if (contrast(page.muted, behind) >= 4.5) return hex(color)
    }
    return hex(page.end)
}

/** Owns only `data-tint` and the two tint variables. Extension pages only: the cards on web pages have no tinted background. */
export function applyBackgroundTint(root: HTMLElement, accentColor: string | null, backgroundTint: string | undefined): void {
    if (accentColor === null && backgroundTint === undefined) {
        root.removeAttribute('data-tint')
        root.style.removeProperty('--ui-tint-light')
        root.style.removeProperty('--ui-tint-dark')
        return
    }
    const tint = backgroundTint ?? matchedTint(accentColor)
    root.style.setProperty('--ui-tint-light', readableTint('light', tint, accentColor))
    root.style.setProperty('--ui-tint-dark', readableTint('dark', tint, accentColor))
    root.setAttribute('data-tint', 'custom')
}
