import * as z from 'zod/mini'
import { actionSettingsSchema, defaultActions, MAX_ACTIONS } from './actions'
import { appearanceSettingsSchema, defaultAppearanceSettings, defaultHistorySettings, defaultOcrSettings, defaultQuickCardSettings, defaultRenderingSettings, defaultSelectionSettings, defaultSitesSettings, defaultSpeechSettings, defaultVocabularySettings, historySettingsSchema, ocrSettingsSchema, quickCardSettingsSchema, renderingSettingsSchema, selectionSettingsSchema, sitesSettingsSchema, speechSettingsSchema, vocabularySettingsSchema, type AppearanceSettings, type OcrSettings, type RecognitionModelView } from './feature-settings'
import { generationPreferencesSchema } from './generation-preferences'
import { isParameterStyleAllowed, modelCapabilityOverrideSchema } from './model-capabilities'
import { isDialectAllowed, PROVIDER_DIALECTS, PROVIDER_PROTOCOLS, translationSettingsSchema } from './settings'
import { SETTINGS_FORMAT, upgradeStored } from './stored-formats'

/** Longer waits a model may ask for; a model without one uses the worker's 60 s default. */
export const MODEL_IDLE_TIMEOUT_SECONDS = [120, 300] as const

export const providerModelSchema = z.object({
    id: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
    generationPreferences: generationPreferencesSchema,
    /** User-defined capability profile; replaces the catalog entry as a whole. */
    capabilities: z.optional(modelCapabilityOverrideSchema),
    /** How long a request may receive nothing before it is stopped. */
    idleTimeoutSeconds: z.optional(z.literal(MODEL_IDLE_TIMEOUT_SECONDS)),
})

export const providerSettingsSchema = z.object({
    id: z.string().check(z.minLength(1), z.maxLength(64)),
    name: z.string().check(z.trim(), z.minLength(1), z.maxLength(100)),
    protocol: z.enum(PROVIDER_PROTOCOLS),
    dialect: z.enum(PROVIDER_DIALECTS),
    baseUrl: z.string().check(z.minLength(1), z.maxLength(2048)),
    apiKey: z.string().check(z.maxLength(4096)),
    // Trimmed like the model ID it names, as is every reference to a model: a pasted space must not leave it without one.
    defaultModelId: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
    models: z.array(providerModelSchema).check(z.minLength(1), z.maxLength(50)),
}).check(z.superRefine((provider, ctx) => {
    if (!isDialectAllowed(provider.protocol, provider.dialect)) {
        ctx.addIssue({ code: 'custom', path: ['dialect'], message: 'This endpoint type is not available for the selected protocol.', params: { reason: 'dialect-not-allowed' } })
    }
    if (!provider.models.some((model) => model.id === provider.defaultModelId)) {
        ctx.addIssue({ code: 'custom', path: ['defaultModelId'], message: 'Select a configured default model.', params: { reason: 'default-model-missing' } })
    }
    provider.models.forEach((model, index) => {
        if (model.capabilities && !isParameterStyleAllowed(provider.protocol, model.capabilities.parameterStyle)) {
            ctx.addIssue({ code: 'custom', path: ['models', index, 'capabilities', 'parameterStyle'], message: 'This parameter style is not available for the selected protocol.', params: { reason: 'capability-style-protocol' } })
        }
    })
    if (new Set(provider.models.map((model) => model.id)).size !== provider.models.length) {
        ctx.addIssue({ code: 'custom', path: ['models'], message: 'Model IDs must be unique within a provider.', params: { reason: 'model-ids-duplicate' } })
    }
}))

export const settingsSchema = z.object({
    schemaVersion: z.literal(3),
    revision: z.int().check(z.nonnegative()),
    defaultProviderId: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
    providers: z.array(providerSettingsSchema).check(z.maxLength(50)),
    actions: z.array(actionSettingsSchema).check(z.minLength(1), z.maxLength(MAX_ACTIONS)),
    translation: translationSettingsSchema,
    history: historySettingsSchema,
    speech: speechSettingsSchema,
    rendering: renderingSettingsSchema,
    vocabulary: vocabularySettingsSchema,
    // Site rules stay in the worker and the Options page; neither projection carries them.
    sites: sitesSettingsSchema,
    // Theme: reaches pages through the site-policy reply, not the content-script projection.
    appearance: appearanceSettingsSchema,
    // Selection preferences: pages get the effective switches through the site-policy reply.
    selection: selectionSettingsSchema,
    // Selection card preferences: reach pages through the site-policy reply, never through a projection.
    quickCard: quickCardSettingsSchema,
    // Image recognition: reaches the overlay through its session, the workbench through its projection.
    ocr: ocrSettingsSchema,
    // The side panel suggests a backup unless this says no; there is only one way to say yes.
    backupReminder: z.optional(z.literal(false)),
    // The browser's context menu has the items of the extension unless this says no, stored the same way.
    contextMenu: z.optional(z.literal(false)),
}).check(z.superRefine((settings, ctx) => {
    if (settings.defaultProviderId !== undefined && !settings.providers.some((p) => p.id === settings.defaultProviderId)) {
        ctx.addIssue({ code: 'custom', path: ['defaultProviderId'], message: 'The default provider no longer exists.', params: { reason: 'default-provider-gone' } })
    }
    for (const field of ['providers', 'actions'] as const) {
        if (new Set(settings[field].map((item) => item.id)).size !== settings[field].length) {
            ctx.addIssue({ code: 'custom', path: [field], message: 'IDs must be unique.', params: { reason: 'ids-duplicate' } })
        }
    }
    if (!settings.actions.some((action) => action.id === 'translate' && action.kind === 'translate')) {
        ctx.addIssue({ code: 'custom', path: ['actions'], message: 'The Translate action must be retained.', params: { reason: 'translate-action-required' } })
    }
    settings.actions.forEach((action, index) => {
        for (const override of action.overrides) {
            const provider = settings.providers.find((p) => p.id === override.providerId)
            if (!provider?.models.some((model) => model.id === override.modelId)) {
                ctx.addIssue({ code: 'custom', path: ['actions', index, 'overrides'], message: 'An override refers to a missing provider or model.', params: { reason: 'override-target-missing' } })
            }
        }
    })
    settings.sites.overrides.forEach((override, index) => {
        if (override.actionId !== undefined && !settings.actions.some((action) => action.id === override.actionId)) {
            ctx.addIssue({ code: 'custom', path: ['sites', 'overrides', index, 'actionId'], message: 'The site action no longer exists.', params: { reason: 'site-action-missing' } })
        }
    })
}))

export type ProviderModel = z.infer<typeof providerModelSchema>
export type ProviderSettings = z.infer<typeof providerSettingsSchema>
export type Settings = z.infer<typeof settingsSchema>

export const DEFAULT_SETTINGS: Settings = {
    schemaVersion: 3,
    revision: 0,
    providers: [],
    actions: defaultActions(),
    translation: { sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' } },
    history: defaultHistorySettings(),
    speech: defaultSpeechSettings(),
    rendering: defaultRenderingSettings(),
    vocabulary: defaultVocabularySettings(),
    sites: defaultSitesSettings(),
    appearance: defaultAppearanceSettings(),
    selection: defaultSelectionSettings(),
    quickCard: defaultQuickCardSettings(),
    ocr: defaultOcrSettings(),
}

/**
 * An older version is upgraded first and then has to be a complete current
 * object. An absent storage key yields a fresh default projection; stored null
 * or an invalid object throws. Reading never changes the stored value.
 */
export function parseStoredSettings(raw: unknown): Settings {
    if (raw === undefined) {
        return settingsSchema.parse(DEFAULT_SETTINGS)
    }
    return settingsSchema.parse(upgradeStored(SETTINGS_FORMAT, raw))
}

/**
 * Used when a provider/model is deleted, before the single atomic settings commit. A site's model stays as chosen:
 * dropping it would quietly send that site's text to the default provider. The same goes for the recognition
 * model.
 */
export function reconcileSettingsReferences(settings: Settings): Settings {
    const next: Settings = {
        ...settings,
        providers: settings.providers.map((provider) => ({ ...provider, models: [...provider.models] })),
        actions: settings.actions.map((action) => ({ ...action, overrides: [...action.overrides] })),
        sites: { ...settings.sites, overrides: settings.sites.overrides.map((override) => {
            const copy = { ...override }
            if (copy.actionId !== undefined && !settings.actions.some((action) => action.id === copy.actionId)) delete copy.actionId
            return copy
        }) },
    }
    if (!next.providers.some((p) => p.id === next.defaultProviderId)) {
        const first = next.providers[0]
        if (first) next.defaultProviderId = first.id
        else delete next.defaultProviderId
    }
    for (const provider of next.providers) {
        if (!provider.models.some((model) => model.id === provider.defaultModelId)) {
            provider.defaultModelId = provider.models[0]?.id ?? ''
        }
    }
    for (const action of next.actions) {
        action.overrides = action.overrides.filter((override) => next.providers.some(
            (p) => p.id === override.providerId && p.models.some((model) => model.id === override.modelId)
        ))
    }
    return next
}

/** The recognition choice with the names a page shows; never an address or a key. */
export function projectRecognition({ ocr, providers }: Pick<Settings, 'ocr' | 'providers'>): { language: OcrSettings['language']; model?: RecognitionModelView; useModel?: true } {
    const { language, model, useModel } = ocr
    if (!model) return { language }
    const provider = providers.find((item) => item.id === model.providerId)
    const found = provider?.models.some((item) => item.id === model.modelId)
    return { language, model: { ...model, providerName: provider?.name ?? '', ...(found ? {} : { missing: true }) }, ...(useModel ? { useModel } : {}) }
}

export function projectWorkbenchSettings(settings: Settings) {
    const { theme, language, fontSize, density, accentColor, cardOpacity, backgroundTint } = settings.appearance
    const appearance: AppearanceSettings = {
        theme, language, fontSize, density, accentColor,
        ...(cardOpacity === undefined ? {} : { cardOpacity }), ...(backgroundTint === undefined ? {} : { backgroundTint }),
    }
    return {
        revision: settings.revision,
        ...(settings.defaultProviderId ? { defaultProviderId: settings.defaultProviderId } : {}),
        translation: { ...settings.translation, autoTargets: { ...settings.translation.autoTargets } },
        providers: settings.providers.map((provider) => ({
            id: provider.id, name: provider.name, defaultModelId: provider.defaultModelId,
            models: provider.models.map((model) => ({ id: model.id })),
        })),
        actions: settings.actions.map((action) => ({ id: action.id, name: action.name })),
        history: { enabled: settings.history.enabled },
        speech: { rate: settings.speech.rate, voices: settings.speech.voices.map((voice) => ({ ...voice })) },
        rendering: { ...settings.rendering },
        vocabulary: { ...settings.vocabulary },
        ocr: projectRecognition(settings),
        appearance,
    }
}

export type WorkbenchSettings = ReturnType<typeof projectWorkbenchSettings>
