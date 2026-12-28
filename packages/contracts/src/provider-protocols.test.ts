import { describe, expect, it } from 'vitest'
import { isDialectAllowed, PROTOCOL_DIALECTS, PROVIDER_PROTOCOLS } from './settings'
import { DEFAULT_SETTINGS, parseStoredSettings, settingsSchema, type Settings } from './settings-schema'

const stored: Settings = {
    ...DEFAULT_SETTINGS,
    defaultProviderId: 'p',
    providers: [{ id: 'p', name: 'Private', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://private.example/v1', apiKey: 'k', defaultModelId: 'model-a', models: [{ id: 'model-a', generationPreferences: { reasoning: { mode: 'provider-default' } } }] }],
}

describe('provider protocols', () => {
    it('accepts every protocol with its allowed endpoints and rejects azure elsewhere', () => {
        const settings = parseStoredSettings(stored)
        const provider = settings.providers[0]!
        for (const protocol of PROVIDER_PROTOCOLS) {
            for (const dialect of PROTOCOL_DIALECTS[protocol]) {
                expect(settingsSchema.safeParse({ ...settings, providers: [{ ...provider, protocol, dialect }] }).success, `${protocol}/${dialect}`).toBe(true)
            }
        }
        expect(isDialectAllowed('anthropic-messages', 'azure')).toBe(false)
        expect(isDialectAllowed('gemini-generate-content', 'azure')).toBe(false)
        expect(isDialectAllowed('openai-chat', 'azure')).toBe(true)
        for (const protocol of ['anthropic-messages', 'gemini-generate-content'] as const) {
            const result = settingsSchema.safeParse({ ...settings, providers: [{ ...provider, protocol, dialect: 'azure' }] })
            expect(result.success).toBe(false)
            expect(result.error?.issues[0]?.path).toEqual(['providers', 0, 'dialect'])
        }
        expect(settingsSchema.safeParse({ ...settings, providers: [{ ...provider, protocol: 'openai-completions' }] }).success).toBe(false)
    })

    it('accepts the OpenAI Responses protocol with its three dialects and no Bearer gateway variant', () => {
        const settings = parseStoredSettings(stored)
        const provider = settings.providers[0]!
        expect(PROVIDER_PROTOCOLS).toContain('openai-responses')
        expect(PROTOCOL_DIALECTS['openai-responses']).toEqual(['standard', 'azure', 'custom'])
        expect(isDialectAllowed('openai-responses', 'azure')).toBe(true)
        expect(isDialectAllowed('openai-responses', 'custom-bearer')).toBe(false)
        for (const dialect of ['standard', 'azure', 'custom'] as const) {
            expect(settingsSchema.safeParse({ ...settings, providers: [{ ...provider, protocol: 'openai-responses', dialect }] }).success, dialect).toBe(true)
        }
        const bearer = settingsSchema.safeParse({ ...settings, providers: [{ ...provider, protocol: 'openai-responses', dialect: 'custom-bearer' }] })
        expect(bearer.success).toBe(false)
        expect(bearer.error?.issues[0]?.path).toEqual(['providers', 0, 'dialect'])
        // The Responses effort style belongs to this protocol alone; the Chat Completions spelling is rejected here and vice versa.
        const responsesStyle = { reasoning: { kind: 'effort', values: ['low', 'high'], canDisable: false }, temperature: { supported: false }, parameterStyle: 'openai-responses.reasoning-effort' }
        const withProfile = (protocol: 'openai-chat' | 'openai-responses', parameterStyle: string) =>
            settingsSchema.safeParse({ ...settings, providers: [{ ...provider, protocol, models: [{ ...provider.models[0]!, capabilities: { ...responsesStyle, parameterStyle } }] }] }).success
        expect(withProfile('openai-responses', 'openai-responses.reasoning-effort')).toBe(true)
        expect(withProfile('openai-responses', 'openai.reasoning-effort')).toBe(false)
        expect(withProfile('openai-chat', 'openai-responses.reasoning-effort')).toBe(false)
    })

    it('keeps stored objects of every protocol readable without a schema version bump', () => {
        const openai = parseStoredSettings(stored)
        expect(openai.schemaVersion).toBe(3)
        expect(openai.providers[0]?.protocol).toBe('openai-chat')
        expect(parseStoredSettings(openai)).toEqual(openai)
        const anthropic = parseStoredSettings({ ...openai, providers: [{ ...openai.providers[0]!, protocol: 'anthropic-messages', dialect: 'standard', baseUrl: 'https://api.anthropic.com' }] })
        expect(anthropic.schemaVersion).toBe(3)
        expect(anthropic.providers[0]?.protocol).toBe('anthropic-messages')
        expect(parseStoredSettings(anthropic)).toEqual(anthropic)
    })
})
