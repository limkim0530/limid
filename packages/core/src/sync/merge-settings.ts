import type { Settings } from '@limid/contracts'

/**
 * Merging the settings of two devices. A part changed on one side is taken from that side; a
 * part changed on both sides is a conflict the user decides, never a silent overwrite.
 */
export type SettingsSide = 'local' | 'cloud'
export type SettingsPart = Exclude<keyof Settings, 'schemaVersion' | 'revision'>
export type SettingsMerge = { settings: Settings; conflicts?: undefined } | { conflicts: SettingsPart[] }

export interface SettingsMergeRules {
    /** Repairs references between the merged parts; undefined when the result is not valid settings. */
    complete: (settings: Settings) => Settings | undefined
    /** A configuration that was never changed, or has just been reset. */
    pristine: (settings: Settings) => boolean
}

/** Stable text of a JSON value: the order of object keys carries no meaning, the order of a list does. */
export function canonicalJson(value: unknown): string {
    return JSON.stringify(value, (_key, item: unknown) => typeof item === 'object' && item !== null && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left < right ? -1 : 1)) : item) ?? ''
}
const same = (left: unknown, right: unknown): boolean => canonicalJson(left) === canonicalJson(right)

/** What leaves this device: no API keys, no voices (every system has its own) and no pause switch. */
export function portableSettings(settings: Settings): Settings {
    return {
        ...settings, revision: 0,
        providers: settings.providers.map((provider) => ({ ...provider, apiKey: '' })),
        speech: { ...settings.speech, voices: [] },
        sites: { ...settings.sites, paused: false },
    }
}

/** Portable settings as this device will save them. A key is used only at the address it was entered for. */
export function adoptSettings(portable: Settings, current: Settings, sameAddress: (left: string, right: string) => boolean): Settings {
    return {
        ...portable, revision: current.revision,
        providers: portable.providers.map((provider) => {
            const own = current.providers.find((candidate) => candidate.id === provider.id)
            return own && sameAddress(own.baseUrl, provider.baseUrl) ? { ...provider, apiKey: own.apiKey } : provider
        }),
        speech: { ...portable.speech, voices: current.speech.voices },
        sites: { ...portable.sites, paused: current.sites.paused },
    }
}

const PARTS_WITH_IDS = ['providers', 'actions'] as const
type ItemPart = (typeof PARTS_WITH_IDS)[number]
const hasIds = (part: SettingsPart): part is ItemPart => (PARTS_WITH_IDS as readonly string[]).includes(part)
const partsOf = (...settings: readonly Settings[]): SettingsPart[] =>
    [...new Set(settings.flatMap((item) => Object.keys(item)))].filter((key) => key !== 'schemaVersion' && key !== 'revision') as SettingsPart[]

/** Undefined stands for "not there" on every side, so adding and removing follow the same rule. */
function pick<T>(synced: T | undefined, local: T | undefined, cloud: T | undefined, prefer: SettingsSide | undefined): { value: T | undefined } | undefined {
    if (same(local, cloud) || same(synced, cloud)) return { value: local }
    if (same(synced, local)) return { value: cloud }
    return prefer && { value: prefer === 'local' ? local : cloud }
}

function mergeItems<T extends { id: string }>(synced: readonly T[], local: readonly T[], cloud: readonly T[], prefer: SettingsSide | undefined): T[] | undefined {
    const ids = (items: readonly T[]): string[] => items.map((item) => item.id)
    // Only this device moved entries: keep its order. Otherwise the cloud's order counts, with new local entries at the end.
    const [first, second] = same(ids(cloud), ids(synced)) ? [local, cloud] : [cloud, local]
    const merged: T[] = []
    for (const id of new Set([...ids(first), ...ids(second)])) {
        const find = (items: readonly T[]): T | undefined => items.find((item) => item.id === id)
        const picked = pick(find(synced), find(local), find(cloud), prefer)
        if (!picked) return undefined
        if (picked.value) merged.push(picked.value)
    }
    return merged
}

/** All three are portable settings; `synced` is what both sides had after the last sync. */
export function mergeSettings(synced: Settings | undefined, local: Settings, cloud: Settings, rules: SettingsMergeRules, prefer?: SettingsSide): SettingsMerge {
    if (same(local, cloud)) return { settings: cloud }
    const differing = partsOf(local, cloud).filter((part) => !same(local[part], cloud[part]))
    const whole = (): SettingsMerge => prefer ? { settings: prefer === 'local' ? local : cloud } : { conflicts: differing }
    if (!synced) {
        if (rules.pristine(local)) return { settings: cloud }
        if (rules.pristine(cloud)) return { settings: local }
        return whole()
    }
    if (same(local, synced)) return { settings: cloud }
    // Reset on this device: the empty configuration must not reach the others unasked.
    if (rules.pristine(local)) return whole()
    if (same(cloud, synced)) return { settings: local }
    const merged: Record<string, unknown> = { schemaVersion: local.schemaVersion, revision: 0 }
    const conflicts: SettingsPart[] = []
    for (const part of partsOf(synced, local, cloud)) {
        const value = hasIds(part) ? mergeItems<{ id: string }>(synced[part], local[part], cloud[part], prefer)
            : pick<unknown>(synced[part], local[part], cloud[part], prefer)
        if (value === undefined) conflicts.push(part)
        else if (Array.isArray(value)) merged[part] = value
        else if ('value' in value && value.value !== undefined) merged[part] = value.value
    }
    if (conflicts.length > 0) return { conflicts }
    const settings = rules.complete(merged as Settings)
    return settings ? { settings } : whole()
}
