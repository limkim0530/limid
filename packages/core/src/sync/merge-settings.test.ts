import { DEFAULT_SETTINGS, defaultActions, reconcileSettingsReferences, settingsSchema, type Settings } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { adoptSettings, canonicalJson, mergeSettings, portableSettings, type SettingsMergeRules } from './merge-settings'

const provider = (id: string, overrides: Partial<Settings['providers'][number]> = {}): Settings['providers'][number] => ({
    id, name: id, protocol: 'openai-chat', dialect: 'standard', baseUrl: `https://${id}.example/v1`, apiKey: '', defaultModelId: 'm', models: [{ id: 'm', generationPreferences: { reasoning: { mode: 'provider-default' } } }], ...overrides,
})
const make = (overrides: Partial<Settings> = {}): Settings => settingsSchema.parse({ ...DEFAULT_SETTINGS, ...overrides })
const rules: SettingsMergeRules = {
    complete: (settings) => { const parsed = settingsSchema.safeParse(reconcileSettingsReferences(settings)); return parsed.success ? parsed.data : undefined },
    pristine: (settings) => canonicalJson(settings) === canonicalJson(portableSettings(DEFAULT_SETTINGS)),
}
const synced = make({ providers: [provider('a'), provider('b')], defaultProviderId: 'a' })
const merged = (local: Settings, cloud: Settings, prefer?: 'local' | 'cloud', base: Settings | undefined = synced): Settings => {
    const result = mergeSettings(base, local, cloud, rules, prefer)
    if (result.conflicts) throw new Error(`Unexpected conflict: ${result.conflicts.join()}`)
    return result.settings
}
const conflicts = (local: Settings, cloud: Settings, base: Settings | undefined = synced): string[] | undefined => mergeSettings(base, local, cloud, rules).conflicts

describe('mergeSettings after an earlier sync', () => {
    it('takes a part from the side that changed it', () => {
        const local = { ...synced, history: { ...synced.history, maxItems: 500 } }
        const cloud = { ...synced, translation: { ...synced.translation, targetLanguage: 'ja' as const } }
        expect(merged(local, cloud)).toMatchObject({ history: { maxItems: 500 }, translation: { targetLanguage: 'ja' } })
        expect(merged(local, synced)).toEqual(local)
        expect(merged(synced, cloud)).toEqual(cloud)
    })

    it('names a part both sides changed, and applies the answer to the conflicting parts only', () => {
        const local = { ...synced, history: { ...synced.history, maxItems: 500 }, rendering: { ...synced.rendering, markdown: false } }
        const cloud = { ...synced, history: { ...synced.history, maxItems: 200 } }
        expect(conflicts(local, cloud)).toEqual(['history'])
        expect(merged(local, cloud, 'local')).toMatchObject({ history: { maxItems: 500 }, rendering: { markdown: false } })
        expect(merged(local, cloud, 'cloud')).toMatchObject({ history: { maxItems: 200 }, rendering: { markdown: false } })
    })

    it('does not ask when both sides made the same change', () => {
        const both = { ...synced, history: { ...synced.history, maxItems: 500 } }
        expect(merged(both, { ...both })).toEqual(both)
    })

    it('merges providers one by one', () => {
        const local = { ...synced, providers: [provider('a', { name: 'Renamed' }), provider('b'), provider('mine')] }
        const cloud = { ...synced, providers: [provider('a'), provider('theirs')] }
        const result = merged(local, cloud)
        expect(result.providers.map(({ id, name }) => [id, name])).toEqual([['a', 'Renamed'], ['theirs', 'theirs'], ['mine', 'mine']])
    })

    it('asks when one side deleted a provider the other changed', () => {
        const local = { ...synced, providers: [provider('a')] }
        const cloud = { ...synced, providers: [provider('a'), provider('b', { name: 'Renamed' })] }
        expect(conflicts(local, cloud)).toEqual(['providers'])
        expect(merged(local, cloud, 'cloud').providers.map(({ name }) => name)).toEqual(['a', 'Renamed'])
        expect(merged(local, cloud, 'local').providers.map(({ name }) => name)).toEqual(['a'])
    })

    it('keeps the order of the side that moved an action', () => {
        const actions = defaultActions()
        const moved = [...actions].reverse()
        const changed = actions.map((action, index) => index === 0 ? { ...action, outputRenderingFormat: 'text' as const } : action)
        expect(merged({ ...synced, actions: moved }, { ...synced, actions: changed }).actions.map(({ id }) => id)).toEqual(moved.map(({ id }) => id))
        expect(merged({ ...synced, actions: changed }, { ...synced, actions: moved }).actions.map(({ id }) => id)).toEqual(moved.map(({ id }) => id))
        expect(merged({ ...synced, actions: moved }, { ...synced, actions: changed }).actions.some(({ outputRenderingFormat }) => outputRenderingFormat === 'text')).toBe(true)
    })

    it('repairs a reference to a provider the other side deleted', () => {
        const local = { ...synced, defaultProviderId: 'b' }
        const cloud = { ...synced, providers: [provider('a')] }
        const result = merged(local, cloud)
        expect(result.providers.map(({ id }) => id)).toEqual(['a'])
        expect(result.defaultProviderId).not.toBe('b')
    })

    it('asks when the merged settings would not be valid', () => {
        const many = (prefix: string) => [...synced.providers, ...Array.from({ length: 25 }, (_, index) => provider(`${prefix}${index}`))]
        const local = { ...synced, providers: many('x') }, cloud = { ...synced, providers: many('y') }
        expect(conflicts(local, cloud)).toEqual(['providers'])
        expect(merged(local, cloud, 'cloud')).toEqual(cloud)
    })

    it('asks before a reset on this device reaches the others', () => {
        const reset = portableSettings(DEFAULT_SETTINGS)
        expect(conflicts(reset, synced)).toContain('providers')
        expect(merged(reset, synced, 'local')).toEqual(reset)
        expect(merged(reset, synced, 'cloud')).toEqual(synced)
    })
})

describe('mergeSettings on the first connection', () => {
    const own = make({ providers: [provider('mine')], defaultProviderId: 'mine' })
    const none = (local: Settings, cloud: Settings, prefer?: 'local' | 'cloud') => mergeSettings(undefined, local, cloud, rules, prefer)
    it('takes the cloud on a new device and keeps this device when the cloud is empty', () => {
        expect(none(portableSettings(DEFAULT_SETTINGS), own)).toEqual({ settings: own })
        expect(none(own, portableSettings(DEFAULT_SETTINGS))).toEqual({ settings: own })
        expect(none(own, { ...own })).toEqual({ settings: own })
    })
    it('asks when both are configured, and the answer decides about all of them', () => {
        const cloud = { ...synced, history: { ...synced.history, maxItems: 500 } }
        expect(none(own, cloud).conflicts).toEqual(expect.arrayContaining(['providers', 'defaultProviderId', 'history']))
        expect(none(own, cloud, 'local')).toEqual({ settings: own })
        expect(none(own, cloud, 'cloud')).toEqual({ settings: cloud })
    })
})

describe('what stays on this device', () => {
    const current = make({
        revision: 7, providers: [provider('a', { apiKey: 'key-a' }), provider('b', { apiKey: 'key-b' })], defaultProviderId: 'a',
        speech: { ...DEFAULT_SETTINGS.speech, voices: [{ language: 'en', voiceURI: 'Aria' }] }, sites: { ...DEFAULT_SETTINGS.sites, paused: true },
    })
    it('sends no key, voice, pause switch or revision', () => {
        const portable = portableSettings(current)
        expect(JSON.stringify(portable)).not.toContain('key-')
        expect(portable).toMatchObject({ revision: 0, speech: { voices: [] }, sites: { paused: false } })
    })
    it('uses a key only at the address it was entered for', () => {
        const cloud = { ...portableSettings(current), providers: [provider('a', { name: 'Renamed' }), provider('b', { baseUrl: 'https://other.example/v1' }), provider('c')] }
        const adopted = adoptSettings(cloud, current, (left, right) => left === right)
        expect(adopted.providers.map(({ apiKey }) => apiKey)).toEqual(['key-a', '', ''])
        expect(adopted).toMatchObject({ revision: 7, speech: { voices: current.speech.voices }, sites: { paused: true } })
    })
})
