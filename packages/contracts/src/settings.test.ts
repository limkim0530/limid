import { describe, expect, it } from 'vitest'
import { isDialectAllowed, projectSettings, PROTOCOL_DIALECTS } from './settings'
import { DEFAULT_SETTINGS, type Settings } from './settings-schema'

const provider: Settings['providers'][number] = {
    id: 'p1',
    name: 'OpenAI',
    protocol: 'openai-chat',
    dialect: 'standard',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test',
    defaultModelId: 'gpt-4o-mini',
    models: [{ id: 'gpt-4o-mini', generationPreferences: { reasoning: { mode: 'provider-default' } } }],
}

describe('settings projection', () => {
    it('never exposes apiKey or baseUrl', () => {
        const projection = projectSettings({ ...DEFAULT_SETTINGS, defaultProviderId: 'p1', providers: [provider] })
        const serialized = JSON.stringify(projection)
        expect(serialized).not.toContain('sk-test')
        expect(serialized).not.toContain('api.openai.com')
        expect(projection).toEqual({
            version: 1, revision: 0,
            actions: DEFAULT_SETTINGS.actions.map(({ id, name }) => ({ id, name })), hasDefaultProvider: true,
            defaultProviderName: 'OpenAI',
            defaultProviderId: 'p1',
            defaultModelId: 'gpt-4o-mini',
            translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'auto' },
            speech: { rate: 1, voices: [] },
            rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
        })
    })

    it('carries speech preferences but never history, vocabulary, site rules, appearance, selection preferences or provider details', () => {
        const settings: Settings = { ...DEFAULT_SETTINGS, speech: { rate: 1.5, voices: [{ language: 'en', voiceURI: 'Voice A' }] }, sites: { ...DEFAULT_SETTINGS.sites, excluded: ['private-site.example'] }, appearance: { theme: 'dark', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null }, selection: { inputControls: false, autoOpen: true }, quickCard: { layout: 'compact', startPinned: true, placement: 'remembered' } }
        const projection = projectSettings(settings)
        expect(projection.speech).toEqual({ rate: 1.5, voices: [{ language: 'en', voiceURI: 'Voice A' }] })
        expect(projection).not.toHaveProperty('history')
        expect(projection).not.toHaveProperty('vocabulary')
        expect(projection).not.toHaveProperty('providers')
        expect(projection).not.toHaveProperty('sites')
        // The theme reaches pages through the site-policy reply instead; so does the text-control switch.
        expect(projection).not.toHaveProperty('appearance')
        expect(projection).not.toHaveProperty('selection')
        // Translate on selection and the card preferences as well.
        expect(projection).not.toHaveProperty('quickCard')
        expect(JSON.stringify(projection)).not.toMatch(/autoOpen|compact|remembered/)
        expect(JSON.stringify(projection)).not.toContain('private-site')
    })

    it('carries the rendering switch', () => {
        expect(projectSettings(DEFAULT_SETTINGS).rendering).toEqual({ markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false })
        expect(projectSettings({ ...DEFAULT_SETTINGS, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }).rendering).toEqual({ markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false })
    })

    it('never carries a model capability profile', () => {
        const withProfile = { ...provider, models: [{ ...provider.models[0]!, capabilities: { reasoning: { kind: 'toggle' as const, canDisable: true }, temperature: { supported: false as const }, parameterStyle: 'none' as const } }] }
        expect(JSON.stringify(projectSettings({ ...DEFAULT_SETTINGS, defaultProviderId: 'p1', providers: [withProfile] }))).not.toContain('capabilities')
    })

    it('offers the Bearer dialect to Anthropic Messages only', () => {
        expect(PROTOCOL_DIALECTS['anthropic-messages']).toEqual(['standard', 'custom', 'custom-bearer'])
        expect(isDialectAllowed('anthropic-messages', 'custom-bearer')).toBe(true)
        expect(isDialectAllowed('openai-chat', 'custom-bearer')).toBe(false)
        expect(isDialectAllowed('gemini-generate-content', 'custom-bearer')).toBe(false)
    })

    it('reports a missing default provider', () => {
        expect(projectSettings(DEFAULT_SETTINGS).hasDefaultProvider).toBe(false)
    })
})
