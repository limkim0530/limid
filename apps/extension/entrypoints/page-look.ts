import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { applyAppearance } from '../src/features/appearance/apply-appearance'
import { applyBackgroundTint } from '../src/features/appearance/background-tint'
import { applyTheme } from '../src/features/appearance/apply-theme'
import { savedAppearance } from '../src/features/appearance/saved-appearance'
import { readUiLanguage, resolveLocale } from '../src/i18n/locale'

/**
 * A classic script in the head of the settings page and the side panel, so it runs before the first paint. The page
 * scripts are deferred and can come after an empty page was painted.
 */
export default defineUnlistedScript(() => {
    const saved = savedAppearance.read()
    if (!saved) return
    const page = document.documentElement
    page.lang = resolveLocale(saved.language, readUiLanguage())
    applyTheme(page, saved.theme)
    applyAppearance(page, saved)
    applyBackgroundTint(page, saved.accentColor, saved.backgroundTint)
})
