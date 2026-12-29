import type { AppearanceSettings, UiLanguage } from '@limid/contracts'
import { isLocale } from '../../i18n/locale'
import { isAccentColor, parseAppearancePreferences } from './appearance-values'
import { isTheme } from './apply-theme'

const KEY = 'appearance'

/**
 * The saved look, kept where a page can read it before its first paint. A copy for display only:
 * the worker's settings stay the source, and a page replaces the copy whenever it reads them.
 */
export interface SavedAppearance {
    read(): AppearanceSettings | undefined
    write(value: AppearanceSettings): void
}

function parse(raw: unknown): AppearanceSettings | undefined {
    const preferences = parseAppearancePreferences(raw)
    if (!preferences) return undefined
    const { theme, language, backgroundTint } = raw as Record<string, unknown>
    if (!isTheme(theme) || language !== 'auto' && !isLocale(language)) return undefined
    if (backgroundTint === null || backgroundTint !== undefined && !isAccentColor(backgroundTint)) return undefined
    return { theme, language: language satisfies UiLanguage, ...preferences, ...(backgroundTint === undefined ? {} : { backgroundTint }) }
}

/**
 * The copy can be missing, blocked or full; the page then opens in the browser's language and theme. The parameter is
 * not called `storage`: WXT would add its own storage library for that name, even with automatic imports turned off.
 */
export function createSavedAppearance(open: () => Pick<Storage, 'getItem' | 'setItem'>): SavedAppearance {
    return {
        read() {
            try {
                return parse(JSON.parse(open().getItem(KEY) ?? 'null'))
            } catch {
                return undefined
            }
        },
        write({ theme, language, fontSize, density, accentColor, cardOpacity, backgroundTint }) {
            try {
                open().setItem(KEY, JSON.stringify({ theme, language, fontSize, density, accentColor, cardOpacity, backgroundTint }))
            } catch {
                /* only the next first paint is affected */
            }
        },
    }
}

export const savedAppearance = createSavedAppearance(() => localStorage)
