import type { AppearanceDensity, AppearanceFontSize, AppearancePreferences, AppearanceSettings } from '@limid/contracts'

/** Type-only mirrors keep the Kernel and Quick UI free of runtime Contracts / zod. */
export const FONT_SIZES: readonly AppearanceFontSize[] = ['default', 'large']
export const DENSITIES: readonly AppearanceDensity[] = ['comfortable', 'compact']
export const DEFAULT_APPEARANCE_PREFERENCES: Readonly<AppearancePreferences> = { fontSize: 'default', density: 'comfortable', accentColor: null }
export const DEFAULT_UI_APPEARANCE: Readonly<AppearanceSettings> = { theme: 'system', language: 'auto', ...DEFAULT_APPEARANCE_PREFERENCES }

export function isAccentColor(value: unknown): value is string | null {
    // `$` alone also matches before a final newline. Length is part of the current contract.
    return value === null || typeof value === 'string' && value.length === 7 && /^#[0-9a-fA-F]{6}$/.test(value)
}

export function parseAppearancePreferences(raw: unknown): AppearancePreferences | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
    const value = raw as Record<string, unknown>
    const fontSize = FONT_SIZES.find((item) => item === value.fontSize)
    const density = DENSITIES.find((item) => item === value.density)
    if (fontSize === undefined || density === undefined || !isAccentColor(value.accentColor)) return undefined
    return { fontSize, density, accentColor: value.accentColor === null ? null : value.accentColor.toLowerCase() }
}
