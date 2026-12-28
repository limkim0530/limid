/** Voices are listed under these tags, which differ from the most likely region in the Unicode data. */
const VOICE_TAGS: Readonly<Record<string, string>> = {
    ar: 'ar-SA',
    lzh: 'zh-CN',
    no: 'nb-NO',
    pt: 'pt-PT',
    sw: 'sw-KE',
    yue: 'zh-HK',
}

/**
 * Voice language tag (language and region) for an application language code.
 * A code without a region gets its most likely one from `Intl.Locale`; a code
 * that is not a language tag is returned unchanged.
 */
export function speechLanguageTag(code: string): string {
    try {
        const locale = new Intl.Locale(code)
        const known = locale.region ? undefined : VOICE_TAGS[locale.language]
        if (known) return known
        const { language, region } = locale.maximize()
        // Esperanto has no country, only the code for the whole world.
        return region && /^[A-Z]{2}$/.test(region) ? `${language}-${region}` : code
    } catch {
        return code
    }
}
