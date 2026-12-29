import * as z from 'zod/mini'
import { languageCodeSchema, sourceLanguageSchema, targetLanguageSchema } from './language'

/** WHATWG URL is available in every supported runtime; contracts compile without DOM / Node types. */
declare const URL: new (url: string) => { hostname: string; pathname: string; username: string; password: string }

/**
 * Current Settings feature groups are required. Default constructors are used
 * for a new configuration, never to fill stored or imported fields.
 */

export const HISTORY_MIN_ITEMS = 100
export const HISTORY_MAX_ITEMS = 5_000

export const historySettingsSchema = z.object({
    enabled: z.boolean(),
    maxItems: z.int().check(z.minimum(HISTORY_MIN_ITEMS), z.maximum(HISTORY_MAX_ITEMS)),
})

export type HistorySettings = z.infer<typeof historySettingsSchema>

export function defaultHistorySettings(): HistorySettings {
    return { enabled: true, maxItems: 1_000 }
}

export const SPEECH_MIN_RATE = 0.5
export const SPEECH_MAX_RATE = 2

export const speechVoicePreferenceSchema = z.object({
    language: languageCodeSchema,
    voiceURI: z.string().check(z.minLength(1), z.maxLength(500)),
})

export type SpeechVoicePreference = z.infer<typeof speechVoicePreferenceSchema>

export const speechSettingsSchema = z
    .object({
        rate: z.number().check(z.minimum(SPEECH_MIN_RATE), z.maximum(SPEECH_MAX_RATE)),
        voices: z.array(speechVoicePreferenceSchema).check(z.maxLength(100)),
    })
    .check(z.superRefine((speech, ctx) => {
        if (new Set(speech.voices.map((voice) => voice.language)).size !== speech.voices.length) {
            ctx.addIssue({ code: 'custom', path: ['voices'], message: 'Each language can have only one preferred voice.', params: { reason: 'voice-language-duplicate' } })
        }
    }))

export type SpeechSettings = z.infer<typeof speechSettingsSchema>

export function defaultSpeechSettings(): SpeechSettings {
    return { rate: 1, voices: [] }
}

/** Result rendering: Markdown on by default. */
export const renderingSettingsSchema = z.object({ markdown: z.boolean(), wordHover: z.boolean(), lookupAutomatically: z.boolean(), readLookupAloud: z.boolean() })

export type RenderingSettings = z.infer<typeof renderingSettingsSchema>

export function defaultRenderingSettings(): RenderingSettings {
    return { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }
}

/**
 * Vocabulary: single words are looked up as a dictionary entry by default;
 * saving them automatically and marking saved words in web pages are opt-in.
 */
export const vocabularySettingsSchema = z.object({
    dictionaryMode: z.boolean(),
    autoCollect: z.boolean(),
    highlight: z.boolean(),
})

export type VocabularySettings = z.infer<typeof vocabularySettingsSchema>

export function defaultVocabularySettings(): VocabularySettings {
    return { dictionaryMode: true, autoCollect: false, highlight: false }
}

/**
 * Site exclusion rules. A rule is stored in its normalised form only: a
 * lowercase punycode host name without port or trailing dot, or a bracketed
 * IPv6 literal. Normalisation lives in `@limid/core/sites`; a Core test proves
 * its output always passes this schema. The rule list never leaves the worker
 * and the Options page.
 */
export const MAX_SITE_RULES = 200
export const MAX_SITE_RULE_LENGTH = 253
export const MAX_SITE_PATTERN_LENGTH = 1_024
export const SITE_MODES = ['exclude', 'include'] as const

/** Global theme and explicit per-site values; an omitted site theme inherits. */
export const THEMES = ['system', 'light', 'dark'] as const
export type Theme = (typeof THEMES)[number]

export const siteRuleSchema = z
    .string()
    .check(
        z.minLength(1),
        z.maxLength(MAX_SITE_RULE_LENGTH),
        z.regex(/^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$/, 'Enter a host name such as example.com.'),
    )

/** Canonical host, optionally followed by a case-sensitive path glob. */
export const sitePatternSchema = z.string().check(
    z.minLength(1), z.maxLength(MAX_SITE_PATTERN_LENGTH),
    z.refine((pattern) => {
        const slash = pattern.indexOf('/')
        const host = slash < 0 ? pattern : pattern.slice(0, slash)
        if (!siteRuleSchema.safeParse(host).success || /[\s?#\\]/.test(pattern)) return false
        try {
            const url = new URL('https://' + pattern)
            return !url.username && !url.password && url.hostname === host
                && (slash < 0 || url.pathname !== '/' && url.pathname === pattern.slice(slash))
        } catch { return false }
    }, 'Enter a host name such as example.com or a path such as example.com/docs/*.'),
)

export const siteOverrideSchema = z.object({
    pattern: sitePatternSchema,
    sourceLanguage: z.optional(sourceLanguageSchema),
    targetLanguage: z.optional(targetLanguageSchema),
    actionId: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
    inputControls: z.optional(z.boolean()),
    // Translate on selection, per site.
    autoOpen: z.optional(z.boolean()),
    theme: z.optional(z.enum(THEMES)),
    // One inseparable target. It may outlive its provider or model: the page then stops with an error
    // instead of sending its text to whichever provider is the default.
    model: z.optional(z.object({
        providerId: z.string().check(z.minLength(1), z.maxLength(64)),
        modelId: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
    })),
})
export type SiteOverride = z.infer<typeof siteOverrideSchema>

export const sitesSettingsSchema = z
    .object({
        excluded: z.array(sitePatternSchema).check(z.maxLength(MAX_SITE_RULES)),
        included: z.array(sitePatternSchema).check(z.maxLength(MAX_SITE_RULES)),
        mode: z.enum(SITE_MODES),
        paused: z.boolean(),
        overrides: z.array(siteOverrideSchema).check(z.maxLength(MAX_SITE_RULES)),
    })
    .check(z.superRefine((sites, ctx) => {
        for (const field of ['excluded', 'included', 'overrides'] as const) {
            const patterns = field === 'overrides' ? sites.overrides.map((item) => item.pattern) : sites[field]
            if (new Set(patterns).size !== patterns.length) {
                ctx.addIssue({ code: 'custom', path: [field], message: 'Each site can be listed only once.', params: { reason: 'site-duplicate' } })
            }
        }
    }))

export type SitesSettings = z.infer<typeof sitesSettingsSchema>

export function defaultSitesSettings(): SitesSettings {
    return { mode: 'exclude', excluded: [], included: [], paused: false, overrides: [] }
}

/**
 * Appearance: `system` follows `prefers-color-scheme`; `light` / `dark` force
 * the global theme. Site preferences can override the selection trigger and
 * Quick UI. High contrast keeps following the system.
 */
/**
 * Interface languages. `LOCALES` are the resolved languages a surface renders
 * in; `UI_LANGUAGES` adds `auto`, which follows the browser UI language. BCP 47
 * tags, matching `chrome.i18n.getUILanguage()`.
 */
export const LOCALES = ['en', 'zh-CN'] as const
export type Locale = (typeof LOCALES)[number]
export const UI_LANGUAGES = ['auto', ...LOCALES] as const
export type UiLanguage = (typeof UI_LANGUAGES)[number]

/** Global visual preferences, required in the current format. */
export const APPEARANCE_FONT_SIZES = ['default', 'large'] as const
export type AppearanceFontSize = (typeof APPEARANCE_FONT_SIZES)[number]
export const APPEARANCE_DENSITIES = ['comfortable', 'compact'] as const
export type AppearanceDensity = (typeof APPEARANCE_DENSITIES)[number]

const rgbColorSchema = z.string().check(z.length(7), z.regex(/^#[0-9a-fA-F]{6}$/), z.toLowerCase())
export const accentColorSchema = z.nullable(rgbColorSchema)

/** Percent. Below the lower limit even the main text would be hard to read on a page with the opposite brightness. */
export const CARD_OPACITY_MIN = 70
export const CARD_OPACITY_MAX = 100
export const DEFAULT_CARD_OPACITY = 88

const appearancePreferencesShape = {
    fontSize: z.enum(APPEARANCE_FONT_SIZES),
    density: z.enum(APPEARANCE_DENSITIES),
    accentColor: accentColorSchema,
    /** The surface of the cards; absent means the default. */
    cardOpacity: z.optional(z.int().check(z.minimum(CARD_OPACITY_MIN), z.maximum(CARD_OPACITY_MAX))),
}
export const appearancePreferencesSchema = z.object(appearancePreferencesShape)
export type AppearancePreferences = z.infer<typeof appearancePreferencesSchema>

export const appearanceSettingsSchema = z.object({
    theme: z.enum(THEMES),
    language: z.enum(UI_LANGUAGES),
    ...appearancePreferencesShape,
    /** The second background color of extension pages; absent means matched to the accent. */
    backgroundTint: z.optional(rgbColorSchema),
})

export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>

export function defaultAppearanceSettings(): AppearanceSettings {
    return { theme: 'system', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null }
}

/**
 * Selection detection preferences. Named `selection` to leave room for other
 * selection-related preferences later.
 */
export const selectionSettingsSchema = z.object({
    /** Detect selections inside <textarea> and text-like <input>; password fields are never read. */
    inputControls: z.boolean(),
    /** Open the card at once for pointer selections in page text. */
    autoOpen: z.boolean(),
})

export type SelectionSettings = z.infer<typeof selectionSettingsSchema>

export function defaultSelectionSettings(): SelectionSettings {
    return { inputControls: true, autoOpen: false }
}

/**
 * Selection card preferences: the layout, whether new cards start pinned and
 * where they open. Pages receive them through the site-policy reply; the
 * remembered position itself is UI state with its own storage key
 * (`quick-card.ts`), not a setting.
 */
export const QUICK_CARD_LAYOUTS = ['standard', 'compact'] as const
export type QuickCardLayout = (typeof QUICK_CARD_LAYOUTS)[number]
export const QUICK_CARD_PLACEMENTS = ['selection', 'remembered'] as const
export type QuickCardPlacement = (typeof QUICK_CARD_PLACEMENTS)[number]

export const quickCardSettingsSchema = z.object({
    layout: z.enum(QUICK_CARD_LAYOUTS),
    startPinned: z.boolean(),
    placement: z.enum(QUICK_CARD_PLACEMENTS),
})

export type QuickCardSettings = z.infer<typeof quickCardSettingsSchema>

export function defaultQuickCardSettings(): QuickCardSettings {
    return { layout: 'standard', startPinned: false, placement: 'selection' }
}

/** Image recognition. */
export const RECOGNITION_LANGUAGES = ['zh-Hans+en', 'en'] as const
export type RecognitionLanguage = (typeof RECOGNITION_LANGUAGES)[number]

/** Recognition by a configured model. Like a site's model, the target may outlive its provider or model. */
export const recognitionTargetSchema = z.object({
    providerId: z.string().check(z.minLength(1), z.maxLength(64)),
    modelId: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
})

export const ocrSettingsSchema = z.object({
    /** For the local engine only. */
    language: z.enum(RECOGNITION_LANGUAGES),
    /** Receives pictures with `useModel`, or when the user picks it for one image in the side panel. Kept while this device recognizes. */
    model: z.optional(recognitionTargetSchema),
    useModel: z.optional(z.literal(true)),
}).check(z.superRefine((ocr, ctx) => {
    if (ocr.useModel && !ocr.model) {
        ctx.addIssue({ code: 'custom', path: ['useModel'], message: 'Choose a recognition model first.', params: { reason: 'recognition-model-missing' } })
    }
}))

export type OcrSettings = z.infer<typeof ocrSettingsSchema>

/** What the area overlay and the side panel may show about the recognition model. */
export const recognitionModelViewSchema = z.extend(recognitionTargetSchema, {
    /** Empty when the provider is gone. */
    providerName: z.string().check(z.maxLength(100)),
    /** The provider or model was deleted: nothing may be sent. */
    missing: z.optional(z.literal(true)),
})

export type RecognitionModelView = z.infer<typeof recognitionModelViewSchema>

export function defaultOcrSettings(): Pick<OcrSettings, 'language'> {
    return { language: 'zh-Hans+en' }
}
