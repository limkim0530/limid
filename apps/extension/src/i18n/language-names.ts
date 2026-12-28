import type { Locale } from '@limid/contracts'
import { LANGUAGE_NAMES } from '@limid/core/language-names'

/**
 * Language names for the UI. English reuses the Core prompt names (identical
 * copy, one place to maintain); Simplified Chinese is a local table over the
 * same codes. Unknown codes fall back to the code itself. Prompts keep using
 * `LANGUAGE_NAMES` directly.
 */
const ZH_CN_NAMES: Readonly<Record<string, string>> = {
    'en': '英语',
    'en-US': '英语（美国）',
    'en-GB': '英语（英国）',
    'zh-Hans': '简体中文',
    'zh-Hant': '繁体中文',
    'yue': '粤语',
    'lzh': '文言文',
    'ja': '日语',
    'ko': '韩语',
    'fr': '法语',
    'de': '德语',
    'es': '西班牙语',
    'it': '意大利语',
    'ru': '俄语',
    'pt': '葡萄牙语',
    'pt-BR': '葡萄牙语（巴西）',
    'nl': '荷兰语',
    'pl': '波兰语',
    'ar': '阿拉伯语',
    'tr': '土耳其语',
    'uk': '乌克兰语',
    'vi': '越南语',
    'th': '泰语',
    'id': '印度尼西亚语',
    'ms': '马来语',
    'hi': '印地语',
    'bn': '孟加拉语',
    'fa': '波斯语',
    'he': '希伯来语',
    'el': '希腊语',
    'cs': '捷克语',
    'sv': '瑞典语',
    'da': '丹麦语',
    'fi': '芬兰语',
    'no': '挪威语',
    'hu': '匈牙利语',
    'ro': '罗马尼亚语',
    'bg': '保加利亚语',
    'hr': '克罗地亚语',
    'sk': '斯洛伐克语',
    'sl': '斯洛文尼亚语',
    'sr': '塞尔维亚语',
    'lt': '立陶宛语',
    'lv': '拉脱维亚语',
    'et': '爱沙尼亚语',
    'ca': '加泰罗尼亚语',
    'eu': '巴斯克语',
    'gl': '加利西亚语',
    'af': '南非荷兰语',
    'sw': '斯瓦希里语',
    'ur': '乌尔都语',
    'ta': '泰米尔语',
    'te': '泰卢固语',
    'mn': '蒙古语',
    'kk': '哈萨克语',
    'ug': '维吾尔语',
    'tl': '菲律宾语',
    'la': '拉丁语',
    'eo': '世界语',
}

const AUTO: Readonly<Record<Locale, string>> = { 'en': 'Auto-detect', 'zh-CN': '自动检测' }

const CHINESE: Readonly<Record<Locale, string>> = { 'en': 'Chinese', 'zh-CN': '中文' }

const TABLES: Readonly<Record<Locale, Readonly<Record<string, string>>>> = { 'en': LANGUAGE_NAMES, 'zh-CN': ZH_CN_NAMES }

export function languageName(code: string, locale: Locale): string {
    if (code === 'auto') return AUTO[locale]
    if (code.toLowerCase() === 'zh') return CHINESE[locale]
    const table = TABLES[locale]
    const direct = table[code]
    if (direct) return direct
    const lower = code.toLowerCase()
    for (const [known, name] of Object.entries(table)) {
        if (known.toLowerCase() === lower) return name
    }
    return LANGUAGE_NAMES[code] ?? code
}

/** `[code, name]` pairs for selects, in the catalog order. */
export function languageOptions(locale: Locale): [string, string][] {
    return Object.keys(LANGUAGE_NAMES).map((code) => [code, languageName(code, locale)])
}
