import { describe, expect, it } from 'vitest'
import { actionSettingsSchema, defaultActions, templateIssues } from './actions'
import { MAX_SITE_RULES } from './feature-settings'
import { DEFAULT_SETTINGS, MODEL_IDLE_TIMEOUT_SECONDS, parseStoredSettings, projectRecognition, projectWorkbenchSettings, reconcileSettingsReferences, settingsSchema, type Settings } from './settings-schema'

const stored: Settings = {
    ...DEFAULT_SETTINGS,
    defaultProviderId: 'p',
    providers: [{ id: 'p', name: 'Private', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://private.example/v1', apiKey: 'private-test-value', defaultModelId: 'model-a', models: [{ id: 'model-a', generationPreferences: { reasoning: { mode: 'provider-default' } } }] }],
}

describe('Settings and action contracts', () => {
    it('returns defaults when nothing is stored and reads stored current-format objects unchanged', () => {
        expect(parseStoredSettings(undefined)).toEqual(DEFAULT_SETTINGS)
        const result = parseStoredSettings(stored)
        expect(result).toEqual(stored)
        expect(result).not.toBe(stored)
        expect(parseStoredSettings(result)).toEqual(result)
        expect(result.actions.map((item) => item.id)).toEqual(['translate', 'polish', 'summarize', 'analyze', 'big-bang', 'make-sentences'])
    })

    it('rejects non-current versions and corrupt stored values without an initialization fallback', () => {
        expect(() => parseStoredSettings({ ...stored, schemaVersion: 1 })).toThrow()
        for (const value of [null, {}, [], 'settings', 0, false]) {
            expect(() => parseStoredSettings(value)).toThrow()
            expect(settingsSchema.safeParse(value).success).toBe(false)
        }
        expect(settingsSchema.safeParse(undefined).success).toBe(false)
        expect(() => parseStoredSettings({ ...stored, providers: 'corrupt' })).toThrow()
        expect(() => parseStoredSettings('settings')).toThrow()
    })

    it.each(['history', 'speech', 'rendering', 'vocabulary', 'sites', 'appearance', 'selection', 'quickCard', 'sites.included', 'sites.mode', 'sites.paused', 'sites.overrides', 'appearance.language', 'appearance.fontSize', 'appearance.density', 'selection.autoOpen'])('requires current %s for stored and direct input', (path) => {
        for (const replacement of ['missing', 'undefined', 'null'] as const) {
            const value: Record<string, unknown> = structuredClone(stored)
            const parts = path.split('.')
            const field = parts.pop()!
            let parent = value
            for (const part of parts) parent = parent[part] as Record<string, unknown>
            if (replacement === 'missing') Reflect.deleteProperty(parent, field)
            else parent[field] = replacement === 'null' ? null : undefined
            const before = structuredClone(value)
            expect(settingsSchema.safeParse(value).success, replacement).toBe(false)
            expect(() => parseStoredSettings(value), replacement).toThrow()
            expect(value).toEqual(before)
        }
    })

    it('constructs complete fresh defaults only for an absent storage key', () => {
        const expected = {
            schemaVersion: 3, revision: 0, providers: [], actions: defaultActions(),
            translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'auto' },
            history: { enabled: true, maxItems: 1000 }, speech: { rate: 1, voices: [] },
            rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, vocabulary: { dictionaryMode: true, autoCollect: false, highlight: false },
            sites: { excluded: [], included: [], mode: 'exclude', paused: false, overrides: [] },
            appearance: { theme: 'system', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null }, selection: { inputControls: true, autoOpen: false },
            quickCard: { layout: 'standard', startPinned: false, placement: 'selection' }, ocr: { language: 'zh-Hans+en' },
        }
        expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(expected)
        const first = parseStoredSettings(undefined)
        first.history.enabled = false
        first.speech.voices.push({ language: 'en', voiceURI: 'first' })
        first.sites.included.push('example.com')
        first.sites.overrides.push({ pattern: 'example.com', autoOpen: true })
        first.actions[0]!.name = 'Changed'
        expect(parseStoredSettings(undefined)).toEqual(expected)
        expect(DEFAULT_SETTINGS).toEqual(expected)
    })

    it('preserves explicit feature values and validates current enums, types and bounds', () => {
        const current = parseStoredSettings(stored)
        expect(settingsSchema.parse({ ...current, selection: { inputControls: false, autoOpen: false } }).selection).toEqual({ inputControls: false, autoOpen: false })
        expect(settingsSchema.parse({ ...current, selection: { inputControls: true, autoOpen: true } }).selection).toEqual({ inputControls: true, autoOpen: true })
        for (const autoOpen of ['yes', null, 1]) expect(settingsSchema.safeParse({ ...current, selection: { inputControls: true, autoOpen } }).success, String(autoOpen)).toBe(false)
        expect(settingsSchema.safeParse({ ...current, quickCard: { layout: 'compact', startPinned: true, placement: 'remembered' } }).success).toBe(true)
        for (const quickCard of [{}, { layout: 'compact', startPinned: true }, { layout: 'mini', startPinned: false, placement: 'selection' }, { layout: 'standard', startPinned: 'no', placement: 'selection' }, { layout: 'standard', startPinned: false, placement: 'corner' }, null]) {
            expect(settingsSchema.safeParse({ ...current, quickCard }).success, JSON.stringify(quickCard)).toBe(false)
        }
        // A switch that no longer exists is dropped from stored settings.
        expect(settingsSchema.parse({ ...current, ocr: { language: 'en', continuous: true } }).ocr).toEqual({ language: 'en' })
        const model = { providerId: 'gone', modelId: 'gone' }
        // The recognition model may outlive its provider; choosing it by default needs one.
        for (const ocr of [{ language: 'en', model }, { language: 'en', model, useModel: true }]) expect(settingsSchema.parse({ ...current, ocr }).ocr).toEqual(ocr)
        for (const ocr of [{ language: 'en', useModel: true }, { language: 'en', model, useModel: false }, { language: 'en', model: { providerId: 'p' } }, { language: 'en', model: { providerId: '', modelId: 'm' } }]) expect(settingsSchema.safeParse({ ...current, ocr }).success, JSON.stringify(ocr)).toBe(false)
        for (const ocr of [{}, { language: 'fr' }, null, undefined]) expect(settingsSchema.safeParse({ ...current, ocr }).success, JSON.stringify(ocr)).toBe(false)
        for (const selection of [{}, { inputControls: 'yes', autoOpen: false }, { inputControls: null, autoOpen: false }, null]) expect(settingsSchema.safeParse({ ...current, selection }).success, JSON.stringify(selection)).toBe(false)
        for (const theme of ['system', 'light', 'dark']) expect(settingsSchema.safeParse({ ...current, appearance: { theme, language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null } }).success).toBe(true)
        for (const language of ['auto', 'en', 'zh-CN']) expect(settingsSchema.safeParse({ ...current, appearance: { theme: 'system', language, fontSize: 'default', density: 'comfortable', accentColor: null } }).success).toBe(true)
        for (const language of ['zh', 'en-US', '', null]) expect(settingsSchema.safeParse({ ...current, appearance: { theme: 'system', language, fontSize: 'default', density: 'comfortable', accentColor: null } }).success).toBe(false)
        expect(projectWorkbenchSettings({ ...current, appearance: { theme: 'light', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null } }).appearance).toEqual({ theme: 'light', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null })
        for (const theme of ['auto', 'Dark', '', undefined]) expect(settingsSchema.safeParse({ ...current, appearance: { theme, language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null } }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...current, vocabulary: { dictionaryMode: 'on', autoCollect: false, highlight: false } }).success).toBe(false)
        expect(settingsSchema.parse({ ...current, vocabulary: { dictionaryMode: false, autoCollect: true, highlight: false } }).vocabulary).toEqual({ dictionaryMode: false, autoCollect: true, highlight: false })
        for (const maxItems of [100, 5000]) expect(settingsSchema.safeParse({ ...current, history: { enabled: false, maxItems } }).success).toBe(true)
        for (const maxItems of [99, 5001, 100.5]) expect(settingsSchema.safeParse({ ...current, history: { enabled: true, maxItems } }).success).toBe(false)
        for (const rate of [0.5, 2]) expect(settingsSchema.safeParse({ ...current, speech: { rate, voices: [] } }).success).toBe(true)
        for (const rate of [0.49, 2.01]) expect(settingsSchema.safeParse({ ...current, speech: { rate, voices: [] } }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...current, rendering: { markdown: 'yes' } }).success).toBe(false)
        expect(settingsSchema.parse({ ...current, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }).rendering).toEqual({ markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false })
        expect(settingsSchema.safeParse({ ...current, speech: { rate: 1, voices: [{ language: 'en', voiceURI: 'a' }, { language: 'en', voiceURI: 'b' }] } }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...current, speech: { rate: 1.5, voices: [{ language: 'en', voiceURI: 'a' }, { language: 'zh-Hans', voiceURI: 'b' }] } }).success).toBe(true)
    })

    it('validates site rules: normalised hosts only, no duplicates, at most the limit', () => {
        const settings = parseStoredSettings(stored)
        for (const excluded of [['example.com'], ['docs.example.com', 'localhost', '127.0.0.1', '[::1]', 'xn--fsqu00a.xn--0zwm56d'], []]) {
            expect(settingsSchema.safeParse({ ...settings, sites: { ...settings.sites, excluded } }).success, JSON.stringify(excluded)).toBe(true)
        }
        for (const rule of ['', 'Example.com', 'https://example.com', 'example.com/', 'example.com:8080', '*.example.com', 'example .com', '-bad.com', 'a.*.com', 'a'.repeat(64) + '.com', 'example.com.', 'a'.repeat(254)]) {
            expect(settingsSchema.safeParse({ ...settings, sites: { ...settings.sites, excluded: [rule] } }).success, JSON.stringify(rule)).toBe(false)
        }
        expect(settingsSchema.safeParse({ ...settings, sites: { ...settings.sites, excluded: ['example.com', 'example.com'] } }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...settings, sites: { ...settings.sites, excluded: Array.from({ length: MAX_SITE_RULES }, (_, index) => `site${index}.example`) } }).success).toBe(true)
        expect(settingsSchema.safeParse({ ...settings, sites: { ...settings.sites, excluded: Array.from({ length: MAX_SITE_RULES + 1 }, (_, index) => `site${index}.example`) } }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...settings, sites: {} }).success).toBe(false)
    })

    it('preserves genuine current omissions, provider defaults and the field white-list', () => {
        const value = { ...stored, sites: { ...stored.sites, overrides: [{ pattern: 'example.com' }] } }
        const parsed = settingsSchema.parse({ ...value, privateExtra: 'discard' })
        expect(parsed).toEqual(value)
        expect(parsed.providers[0]?.models[0]).toEqual({ id: 'model-a', generationPreferences: { reasoning: { mode: 'provider-default' } } })
        expect(parsed.sites.overrides[0]).toEqual({ pattern: 'example.com' })
        expect(parsed.actions[0]).not.toHaveProperty('userTemplate')
        expect(settingsSchema.parse(DEFAULT_SETTINGS)).not.toHaveProperty('defaultProviderId')
        expect(settingsSchema.safeParse({ ...stored, providers: [{ ...stored.providers[0], models: [{ id: 'model-a', generationPreferences: {} }] }] }).success).toBe(false)
    })

    it('keeps the context menu switch as an optional field that only says "off"', () => {
        expect(DEFAULT_SETTINGS).not.toHaveProperty('contextMenu')
        expect(settingsSchema.parse({ ...DEFAULT_SETTINGS, contextMenu: false }).contextMenu).toBe(false)
        for (const contextMenu of [true, null, 'off']) expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, contextMenu }).success).toBe(false)
    })

    it('accepts only the offered wait times and keeps a model without one unchanged', () => {
        const provider = stored.providers[0]!
        const withWait = (idleTimeoutSeconds: unknown) => settingsSchema.safeParse({ ...stored, providers: [{ ...provider, models: [{ ...provider.models[0], idleTimeoutSeconds }] }] })
        for (const seconds of MODEL_IDLE_TIMEOUT_SECONDS) expect(withWait(seconds).data?.providers[0]?.models[0]?.idleTimeoutSeconds).toBe(seconds)
        for (const invalid of [0, 60, 121, 600, '120', null]) expect(withWait(invalid).success, String(invalid)).toBe(false)
        expect(settingsSchema.parse(stored).providers[0]?.models[0]).not.toHaveProperty('idleTimeoutSeconds')
    })

    it('strips raw protocol fields from model generation preferences', () => {
        const provider = stored.providers[0]!
        const result = settingsSchema.safeParse({ ...stored, providers: [{ ...provider, models: [{ id: 'model-a', generationPreferences: { reasoning: { mode: 'effort', value: 'high' }, reasoning_effort: 'high' } }] }] })
        expect(result.success).toBe(true)
        if (!result.success) throw new Error('unreachable')
        expect(result.data.providers[0]?.models[0]?.generationPreferences).toEqual({ reasoning: { mode: 'effort', value: 'high' } })
    })

    it('trims every reference to a model like the model ID it names', () => {
        const settings = parseStoredSettings(stored), provider = settings.providers[0]!, target = { providerId: 'p', modelId: 'model-a ' }
        const parsed = settingsSchema.parse({ ...settings,
            providers: [{ ...provider, defaultModelId: 'model-a ', models: [{ ...provider.models[0]!, id: 'model-a ' }] }],
            actions: settings.actions.map((action, index) => index ? action : { ...action, overrides: [{ ...target, generationPreferences: provider.models[0]!.generationPreferences }] }),
            sites: { ...settings.sites, overrides: [{ pattern: 'example.com', model: target }] },
            ocr: { ...settings.ocr, model: target, useModel: true },
        })
        expect(parsed.providers[0]).toMatchObject({ defaultModelId: 'model-a', models: [{ id: 'model-a' }] })
        expect([parsed.actions[0]?.overrides[0], parsed.sites.overrides[0]?.model, parsed.ocr.model].map(item => item?.modelId)).toEqual(['model-a', 'model-a', 'model-a'])
    })

    it('rejects duplicate providers/models, missing defaults and missing Translate', () => {
        const settings = parseStoredSettings(stored)
        const provider = settings.providers[0]!
        expect(settingsSchema.safeParse({ ...settings, providers: [provider, provider] }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...settings, providers: [{ ...provider, models: [provider.models[0], provider.models[0]] }] }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...settings, defaultProviderId: 'absent' }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...settings, providers: [{ ...provider, defaultModelId: 'absent' }] }).success).toBe(false)
        expect(settingsSchema.safeParse({ ...settings, actions: settings.actions.slice(1) }).success).toBe(false)
        // Every custom issue carries a stable reason the Options page localizes.
        const reasonOf = (value: unknown): unknown => { const result = settingsSchema.safeParse(value); return result.success ? undefined : (result.error.issues[0] as { params?: { reason?: string } } | undefined)?.params?.reason }
        expect(reasonOf({ ...settings, defaultProviderId: 'absent' })).toBe('default-provider-gone')
        expect(reasonOf({ ...settings, providers: [{ ...provider, defaultModelId: 'absent' }] })).toBe('default-model-missing')
        expect(reasonOf({ ...settings, actions: settings.actions.slice(1) })).toBe('translate-action-required')
    })

    it('accepts a per-model capability profile only when its style belongs to the provider protocol', () => {
        const settings = parseStoredSettings(stored)
        const provider = settings.providers[0]!
        const model = provider.models[0]!
        const custom = { reasoning: { kind: 'effort' as const, values: ['low', 'high'], canDisable: false }, temperature: { supported: false as const }, parameterStyle: 'openai.reasoning-effort' as const }
        const withProfile = { ...settings, providers: [{ ...provider, models: [{ ...model, capabilities: custom }] }] }
        expect(settingsSchema.safeParse(withProfile).success).toBe(true)
        expect(settingsSchema.parse(withProfile).providers[0]!.models[0]!.capabilities).toEqual(custom)
        const reasonOf = (value: unknown): unknown => { const result = settingsSchema.safeParse(value); return result.success ? undefined : (result.error.issues[0] as { params?: { reason?: string } } | undefined)?.params?.reason }
        const crossed = { ...settings, providers: [{ ...provider, models: [{ ...model, capabilities: { ...custom, parameterStyle: 'anthropic.adaptive-effort' } }] }] }
        expect(reasonOf(crossed)).toBe('capability-style-protocol')
        const inverted = { ...settings, providers: [{ ...provider, models: [{ ...model, capabilities: { ...custom, temperature: { supported: true, min: 2, max: 1 } } }] }] }
        expect(reasonOf(inverted)).toBe('capability-range-inverted')
        // No executable content: unknown keys are stripped, unknown styles rejected.
        expect(settingsSchema.safeParse({ ...settings, providers: [{ ...provider, models: [{ ...model, capabilities: { ...custom, parameterStyle: 'vendor.magic' } }] }] }).success).toBe(false)
        // Neither projection carries the profile.
        expect(JSON.stringify(projectWorkbenchSettings(settingsSchema.parse(withProfile)))).not.toContain('capabilities')
    })

    it('removes deleted model/provider references without mutating the original settings', () => {
        const settings = parseStoredSettings(stored)
        settings.actions[0]!.overrides = [{ providerId: 'p', modelId: 'model-a', generationPreferences: { reasoning: { mode: 'provider-default' } } }]
        const next = reconcileSettingsReferences({ ...settings, providers: [] })
        expect(next.defaultProviderId).toBeUndefined()
        expect(next.actions[0]!.overrides).toEqual([])
        expect(settings.actions[0]!.overrides).toHaveLength(1)
        expect(settingsSchema.safeParse(next).success).toBe(true)
    })

    it('keeps the model a site names after that provider was deleted', () => {
        const settings = parseStoredSettings(stored)
        const model = { providerId: 'p', modelId: 'model-a' }
        settings.sites.overrides = [{ pattern: 'docs.example.com', model }]
        const next = reconcileSettingsReferences({ ...settings, providers: [] })
        expect(settingsSchema.parse(next).sites.overrides).toEqual([{ pattern: 'docs.example.com', model }])
        // The pair is inseparable: half a target is no target.
        for (const half of [{ providerId: 'p' }, { modelId: 'model-a' }, { providerId: '', modelId: 'model-a' }, { providerId: 'p', modelId: 'm'.repeat(201) }]) {
            expect(settingsSchema.safeParse({ ...settings, sites: { ...settings.sites, overrides: [{ pattern: 'docs.example.com', model: half }] } }).success).toBe(false)
        }
    })

    it('projects metadata without credentials, URLs, templates or generation overrides', () => {
        const settings = parseStoredSettings(stored)
        settings.actions.push({ outputRenderingFormat: 'inherit' as const, id: 'custom', name: 'Custom', kind: 'custom', systemTemplate: 'private template', userTemplate: '{{text}}', overrides: [] })
        const serialized = JSON.stringify(projectWorkbenchSettings(settings))
        expect(serialized).toContain('model-a')
        for (const privateText of ['private-test-value', 'private.example', 'private template', '{{text}}', 'generationPreferences']) expect(serialized).not.toContain(privateText)
        expect(projectWorkbenchSettings(settings)).toMatchObject({ history: { enabled: true }, speech: { rate: 1, voices: [] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { theme: 'system' } })
        expect(projectWorkbenchSettings({ ...settings, appearance: { theme: 'dark', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null } }).appearance).toEqual({ theme: 'dark', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null })
        expect(projectWorkbenchSettings(settings).history).not.toHaveProperty('maxItems')
        // Site rules stay in the worker and the Options page.
        expect(projectWorkbenchSettings({ ...settings, sites: { ...settings.sites, excluded: ['private-site.example'] } })).not.toHaveProperty('sites')
        expect(JSON.stringify(projectWorkbenchSettings({ ...settings, sites: { ...settings.sites, excluded: ['private-site.example'] } }))).not.toContain('private-site')
        // Selection preferences reach pages through the site-policy reply only.
        expect(projectWorkbenchSettings({ ...settings, selection: { inputControls: false, autoOpen: true } })).not.toHaveProperty('selection')
        // The panel only needs the starting language of its image dialog.
        expect(projectWorkbenchSettings({ ...settings, ocr: { language: 'en' } }).ocr).toEqual({ language: 'en' })
        // The recognition model travels with its display name only; a deleted one stays, marked.
        const target = { providerId: 'p', modelId: 'model-a' }
        expect(projectWorkbenchSettings({ ...settings, ocr: { language: 'en', model: target, useModel: true } }).ocr).toEqual({ language: 'en', model: { ...target, providerName: 'Private' }, useModel: true })
        expect(projectRecognition({ ...settings, ocr: { language: 'en', model: { ...target, modelId: 'gone' } } })).toEqual({ language: 'en', model: { providerId: 'p', modelId: 'gone', providerName: 'Private', missing: true } })
        expect(projectRecognition({ ...settings, ocr: { language: 'en', model: { ...target, providerId: 'gone' } } })).toEqual({ language: 'en', model: { providerId: 'gone', modelId: 'model-a', providerName: '', missing: true } })
        expect(reconcileSettingsReferences({ ...settings, providers: [], ocr: { language: 'en', model: target, useModel: true } }).ocr).toEqual({ language: 'en', model: target, useModel: true })
        // So do the card preferences.
        expect(projectWorkbenchSettings({ ...settings, quickCard: { layout: 'compact', startPinned: true, placement: 'remembered' } })).not.toHaveProperty('quickCard')
    })

    it('only accepts the template variable whitelist and requires text in user content', () => {
        const custom = { outputRenderingFormat: 'inherit' as const, id: 'custom', kind: 'custom', name: 'Custom', systemTemplate: 'Use {{target}}', userTemplate: '{{text}}', overrides: [] }
        expect(actionSettingsSchema.safeParse(custom).success).toBe(true)
        for (const systemTemplate of ['{{text}}', '{{constructor}}', '{{target']) expect(actionSettingsSchema.safeParse({ ...custom, systemTemplate }).success).toBe(false)
        for (const userTemplate of ['empty', '{{text}} {{process.env}}', '{{text}} {{bad']) expect(actionSettingsSchema.safeParse({ ...custom, userTemplate }).success).toBe(false)
        expect(templateIssues('{{text}} {{constructor}} {{bad', false)).toEqual([
            { reason: 'template-text-in-system', message: 'Original text belongs in the user template, not the system template.' },
            { reason: 'template-unknown-placeholder', message: 'Use only {{text}}, {{source}} and {{target}} placeholders.' },
            { reason: 'template-incomplete', message: 'A template placeholder is incomplete.' },
        ])
        const missingText = actionSettingsSchema.safeParse({ ...custom, userTemplate: 'empty' })
        expect(missingText.success ? undefined : missingText.error.issues.map((issue) => (issue as { params?: { reason?: string } }).params?.reason)).toEqual(['user-template-needs-text'])
    })

    it('rejects builtin impersonation and duplicate or dangling overrides', () => {
        expect(actionSettingsSchema.safeParse({ ...defaultActions()[0], id: 'different' }).success).toBe(false)
        const settings = parseStoredSettings(stored)
        const override = { providerId: 'p', modelId: 'model-a', generationPreferences: { reasoning: { mode: 'provider-default' as const } } }
        settings.actions[0]!.overrides = [override, override]
        expect(settingsSchema.safeParse(settings).success).toBe(false)
        settings.actions[0]!.overrides = [{ ...override, modelId: 'different' }]
        expect(settingsSchema.safeParse(settings).success).toBe(false)
    })
})
