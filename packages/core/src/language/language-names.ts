/**
 * Language codes and English display names used inside prompts.
 *
 * The names are the English ones in the Unicode CLDR data. Four use the more
 * familiar form: English (US), English (UK), Classical Chinese and Bengali.
 * The English interface shows the same names.
 */
export const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
    'en': 'English',
    'en-US': 'English (US)',
    'en-GB': 'English (UK)',
    'zh-Hans': 'Simplified Chinese',
    'zh-Hant': 'Traditional Chinese',
    'yue': 'Cantonese',
    'lzh': 'Classical Chinese',
    'ja': 'Japanese',
    'ko': 'Korean',
    'fr': 'French',
    'de': 'German',
    'es': 'Spanish',
    'it': 'Italian',
    'ru': 'Russian',
    'pt': 'Portuguese',
    'pt-BR': 'Brazilian Portuguese',
    'nl': 'Dutch',
    'pl': 'Polish',
    'ar': 'Arabic',
    'tr': 'Turkish',
    'uk': 'Ukrainian',
    'vi': 'Vietnamese',
    'th': 'Thai',
    'id': 'Indonesian',
    'ms': 'Malay',
    'hi': 'Hindi',
    'bn': 'Bengali',
    'fa': 'Persian',
    'he': 'Hebrew',
    'el': 'Greek',
    'cs': 'Czech',
    'sv': 'Swedish',
    'da': 'Danish',
    'fi': 'Finnish',
    'no': 'Norwegian',
    'hu': 'Hungarian',
    'ro': 'Romanian',
    'bg': 'Bulgarian',
    'hr': 'Croatian',
    'sk': 'Slovak',
    'sl': 'Slovenian',
    'sr': 'Serbian',
    'lt': 'Lithuanian',
    'lv': 'Latvian',
    'et': 'Estonian',
    'ca': 'Catalan',
    'eu': 'Basque',
    'gl': 'Galician',
    'af': 'Afrikaans',
    'sw': 'Swahili',
    'ur': 'Urdu',
    'ta': 'Tamil',
    'te': 'Telugu',
    'mn': 'Mongolian',
    'kk': 'Kazakh',
    'ug': 'Uyghur',
    'tl': 'Filipino',
    'la': 'Latin',
    'eo': 'Esperanto',
}

export const SUPPORTED_LANGUAGE_CODES: readonly string[] = Object.keys(LANGUAGE_NAMES)

/**
 * Display name for a language code. Unknown codes fall back to the code
 * itself so prompts stay explicit instead of guessing.
 */
export function languageDisplayName(code: string): string {
    const direct = LANGUAGE_NAMES[code]
    if (direct) {
        return direct
    }
    const lower = code.toLowerCase()
    for (const [known, name] of Object.entries(LANGUAGE_NAMES)) {
        if (known.toLowerCase() === lower) {
            return name
        }
    }
    return code
}
