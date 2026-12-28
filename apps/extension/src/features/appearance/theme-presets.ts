import { hexToHsv, hsvToHex } from '../../ui/color-space'

/** The default accent of `ui/palette.css` in both themes, for a preview that shows them side by side (locked by a test). */
export const DEFAULT_ACCENT_COLORS = {
    light: { accent: '#2563eb', onAccent: '#ffffff' },
    dark: { accent: '#7aaeff', onAccent: '#0c1930' },
} as const

/** Each preset pairs an accent with a background tint. A `null` accent keeps the default, which follows the theme. */
export const THEME_PRESETS = [
    { id: 'default', accent: null, tint: '#93c5fd' },
    { id: 'indigo', accent: '#4f46e5', tint: '#67e8f9' },
    { id: 'violet', accent: '#7c3aed', tint: '#f9a8d4' },
    { id: 'magenta', accent: '#ad1f86', tint: '#c4b5fd' },
    { id: 'red', accent: '#c81e2e', tint: '#fdba74' },
    { id: 'orange', accent: '#b23a08', tint: '#fcd34d' },
    { id: 'green', accent: '#14783a', tint: '#bbe67a' },
    { id: 'teal', accent: '#0f766e', tint: '#7dd3fc' },
] as const

/** The tint for an accent the user picked freely: a pale color one step further on the color wheel, or none for a grey. */
export function matchedTint(accent: string | null): string {
    const color = accent === DEFAULT_ACCENT_COLORS.light.accent ? null : accent
    const preset = THEME_PRESETS.find((item) => item.accent === color)
    if (preset) return preset.tint
    const { h, s } = hexToHsv(color ?? DEFAULT_ACCENT_COLORS.light.accent)
    return hsvToHex({ h: (h + 30) % 360, s: Math.min(.46, s * 1.5), v: .99 })
}
