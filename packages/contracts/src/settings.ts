import type * as z from 'zod/mini'
import type { RenderingSettings, SpeechSettings } from './feature-settings'
import type { translationSettingsSchema } from './language'
import type { SettingsProjectionV1 } from './settings-projection'

export * from './language'

/**
 * Storage key, provider protocol constants and the redacted projection for
 * content scripts. The persisted settings schema lives in `settings-schema.ts`;
 * older published versions are upgraded by the steps in `stored-formats.ts`.
 *
 * Settings of other extensions are never read.
 */

export const SETTINGS_STORAGE_KEY = 'settings' as const

export const PROVIDER_PROTOCOLS = ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini-generate-content'] as const
export type ProviderProtocol = (typeof PROVIDER_PROTOCOLS)[number]

export const PROVIDER_DIALECTS = ['standard', 'azure', 'custom', 'custom-bearer'] as const
export type ProviderDialectId = (typeof PROVIDER_DIALECTS)[number]

/**
 * Dialects each protocol accepts. `standard` is the protocol's official
 * endpoint, `custom` a compatible gateway or proxy; `azure` exists for the two
 * OpenAI protocols (Azure OpenAI's v1 surface serves both `/chat/completions`
 * and `/responses`); `custom-bearer` is an Anthropic-compatible gateway that
 * authenticates with `Authorization: Bearer` instead of `x-api-key`.
 */
export const PROTOCOL_DIALECTS: Record<ProviderProtocol, readonly ProviderDialectId[]> = {
    'openai-chat': ['standard', 'azure', 'custom'],
    'openai-responses': ['standard', 'azure', 'custom'],
    'anthropic-messages': ['standard', 'custom', 'custom-bearer'],
    'gemini-generate-content': ['standard', 'custom'],
}

export function isDialectAllowed(protocol: ProviderProtocol, dialect: ProviderDialectId): boolean {
    return PROTOCOL_DIALECTS[protocol].includes(dialect)
}

/** Only the vendor's own endpoint always needs a key; every compatible dialect may run a keyless local proxy. */
export function isApiKeyMissing(provider: { dialect: ProviderDialectId; apiKey: string }): boolean {
    return provider.dialect === 'standard' && provider.apiKey.trim() === ''
}

/**
 * Redacted view handed to untrusted contexts (content scripts).
 * Deliberately excludes apiKey and baseUrl. Speech preferences (rate, voice
 * names) are included: the Quick UI reads aloud inside the host page and
 * they are not sensitive.
 */
export * from './settings-projection'

/** Structural subset of the stored settings the projection needs; keeps this module independent of the persisted schema. */
export interface ProjectableSettings {
    revision: number
    defaultProviderId?: string | undefined
    translation: z.infer<typeof translationSettingsSchema>
    providers: { id: string; name: string; defaultModelId: string }[]
    speech: SpeechSettings
    rendering: RenderingSettings
    actions: { id: string; name: string }[]
}

export function projectSettings(settings: ProjectableSettings): SettingsProjectionV1 {
    const provider = settings.providers.find((p) => p.id === settings.defaultProviderId)
    return {
        version: 1,
        revision: settings.revision,
        hasDefaultProvider: provider !== undefined,
        ...(provider ? { defaultProviderName: provider.name, defaultProviderId: provider.id, ...(provider.defaultModelId ? { defaultModelId: provider.defaultModelId } : {}) } : {}),
        translation: { ...settings.translation, autoTargets: { ...settings.translation.autoTargets } },
        speech: { rate: settings.speech.rate, voices: settings.speech.voices.map((voice) => ({ ...voice })) },
        rendering: { ...settings.rendering },
        actions: settings.actions.map(({ id, name }) => ({ id, name })),
    }
}
