import type { Locale } from '@limid/contracts'

// Keep this leaf independent of runtime schemas and page catalogs: Quick and
// the Worker's history search both use it. Tests compare the English names
// with the actual Contracts defaults.
const ACTION_NAMES = {
    en: {
        translate: 'Translate',
        polish: 'Polish',
        summarize: 'Summarize',
        analyze: 'Analyze',
        'big-bang': 'Big Bang',
        'make-sentences': 'Make Sentences',
    },
    'zh-CN': {
        translate: '翻译',
        polish: '润色',
        summarize: '总结',
        analyze: '分析',
        'big-bang': '趣味短文',
        'make-sentences': '逐词造句',
    },
} as const satisfies Record<Locale, Record<string, string>>

export const BUILTIN_ACTION_DISPLAY_NAMES = ACTION_NAMES

function isBuiltinId(id: string): id is keyof typeof ACTION_NAMES.en {
    return Object.hasOwn(ACTION_NAMES.en, id)
}

/** Only the six reserved IDs have localized names; custom names are data. */
export function displayActionName(action: { id: string; name: string }, locale: Locale): string {
    return isBuiltinId(action.id) ? ACTION_NAMES[locale][action.id] : action.name
}

/** A custom history row owns its recorded name, independent of current settings. */
export function displayHistoryActionName(item: { actionId: string; actionName: string }, locale: Locale): string {
    return displayActionName({ id: item.actionId, name: item.actionName }, locale)
}

/** Search both supported display names and the original result metadata. */
export function matchesActionName(actionId: string, recordedName: string, needleLower: string): boolean {
    return recordedName.toLowerCase().includes(needleLower)
        || (isBuiltinId(actionId) && Object.values(ACTION_NAMES).some(names => names[actionId].toLowerCase().includes(needleLower)))
}
