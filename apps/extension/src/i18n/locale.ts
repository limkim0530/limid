import type { Locale, UiLanguage } from '@limid/contracts'

/**
 * Interface language resolution. Pure; the only Chrome touch point is
 * `readUiLanguage`, which surfaces call once and pass in.
 *
 * `LOCALES` is mirrored here so the Content Kernel imports only types from
 * contracts; a test asserts both lists agree (same pattern as `isTheme`).
 */
const LOCALES: readonly Locale[] = ['en', 'zh-CN']

export function isLocale(value: unknown): value is Locale {
    return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

/**
 * `auto` follows the browser UI language: Simplified Chinese tags map to
 * `zh-CN`; everything else, including Traditional Chinese, falls back to `en`
 * until a zh-TW catalog exists (a deliberate conservative choice).
 */
export function resolveLocale(language: UiLanguage, uiLanguage: string | undefined): Locale {
    if (language !== 'auto') return language
    const tag = (uiLanguage ?? '').trim().toLowerCase().replace(/_/g, '-')
    if (tag === 'zh' || tag === 'zh-cn' || tag === 'zh-sg' || tag.startsWith('zh-hans')) return 'zh-CN'
    return 'en'
}

/** The browser UI language: `chrome.i18n.getUILanguage()` where available, else `navigator.language`. */
export function readUiLanguage(): string {
    try {
        const language = chrome.i18n.getUILanguage()
        if (language) return language
    } catch {
        /* not an extension context (tests) */
    }
    return typeof navigator === 'undefined' ? 'en' : navigator.language
}
