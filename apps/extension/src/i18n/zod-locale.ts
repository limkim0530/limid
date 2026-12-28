import type { Locale } from '@limid/contracts'
import { en, zhCN } from 'zod/locales'
import * as z from 'zod/mini'

/**
 * Register the zod issue-message locale that matches the interface language. Only the Options page shows zod's own
 * messages (the first three issues of the pre-save validation, catalog mapping failures); every other surface works
 * from `params.reason` sub-codes and never calls this, so the locale packs stay in the Options chunk. `zod/mini`
 * registers no locale by default.
 */
const LOCALES = {
    'en': en,
    'zh-CN': zhCN,
} satisfies Record<Locale, () => { localeError: z.core.$ZodErrorMap }>

let installed: Locale | undefined

export function configureZodLocale(locale: Locale): void {
    if (installed === locale) return
    z.config(LOCALES[locale]())
    installed = locale
}

/** Test seam: forget the installed locale so the next call re-registers. */
export function resetZodLocale(): void {
    installed = undefined
}
