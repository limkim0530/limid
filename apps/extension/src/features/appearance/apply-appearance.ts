import type { AppearancePreferences } from '@limid/contracts'
import { deriveAccentPalette, type AccentColors } from './accent-colors'

const ROLES: readonly (keyof AccentColors)[] = ['accent', 'hover', 'onAccent', 'soft', 'line', 'focus']

/** Own only visual attributes, the opacity of the cards and the twelve custom colors, never position, theme, language or other inline styles. */
export function applyAppearance(target: HTMLElement, value: AppearancePreferences): void {
    target.setAttribute('data-font-size', value.fontSize)
    target.setAttribute('data-density', value.density)
    target.style.setProperty('--ui-card-opacity', value.cardOpacity === undefined ? '' : `${value.cardOpacity}%`)
    if (value.accentColor === null) {
        target.removeAttribute('data-accent')
        for (const theme of ['light', 'dark'] as const) {
            for (const role of ROLES) target.style.removeProperty(`--ui-accent-${theme}-${role}`)
        }
        return
    }
    const palette = deriveAccentPalette(value.accentColor)
    for (const theme of ['light', 'dark'] as const) {
        for (const role of ROLES) target.style.setProperty(`--ui-accent-${theme}-${role}`, palette[theme][role])
    }
    target.setAttribute('data-accent', 'custom')
}
