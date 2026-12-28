import { describe, expect, it } from 'vitest'
import { defaultSitesSettings, MAX_SITE_PATTERN_LENGTH, MAX_SITE_RULES, siteOverrideSchema, sitesSettingsSchema, THEMES } from './feature-settings'
import { DEFAULT_SETTINGS, reconcileSettingsReferences, settingsSchema } from './settings-schema'

describe('site contracts', () => {
    it('preserves complete site values and genuine per-field inheritance', () => {
        const sites = { ...defaultSitesSettings(), included: ['example.com'], mode: 'include', paused: true, overrides: [{ pattern: 'example.com/docs/*' }, { pattern: 'example.com/private/*', inputControls: false, autoOpen: false }] }
        const saved = { ...DEFAULT_SETTINGS, sites }
        const parsed = settingsSchema.parse(saved)
        expect(parsed.schemaVersion).toBe(3)
        expect(parsed.sites).toEqual(sites)
        expect(parsed.sites.overrides[0]).toEqual({ pattern: 'example.com/docs/*' })
        expect(settingsSchema.parse(parsed)).toEqual(parsed)
    })
    it('validates every list, its bounds and its unique keys', () => {
        for (const field of ['excluded', 'included', 'overrides'] as const) {
            const item = field === 'overrides' ? { pattern: 'example.com/docs/*', sourceLanguage: 'auto', inputControls: false, autoOpen: true, theme: 'system' } : 'example.com/docs/*'
            expect(sitesSettingsSchema.safeParse({ ...defaultSitesSettings(), [field]: [item] }).success).toBe(true)
            expect(sitesSettingsSchema.safeParse({ ...defaultSitesSettings(), [field]: [item, item] }).success).toBe(false)
            const entries = Array.from({ length: MAX_SITE_RULES + 1 }, (_, i) => field === 'overrides' ? { pattern: `site${i}.example` } : `site${i}.example`)
            expect(sitesSettingsSchema.safeParse({ ...defaultSitesSettings(), [field]: entries }).success).toBe(false)
            expect(sitesSettingsSchema.safeParse({ ...defaultSitesSettings(), [field]: entries.slice(1) }).success).toBe(true)
        }
        for (const sites of [{ mode: 'anything' }, { paused: 'yes' }, { overrides: [{ pattern: 'example.com', inputControls: 'no' }] }, { overrides: [{ pattern: 'example.com', autoOpen: 'off' }] }, { included: ['example.com/' + 'a'.repeat(MAX_SITE_PATTERN_LENGTH)] }]) {
            expect(sitesSettingsSchema.safeParse({ ...defaultSitesSettings(), ...sites }).success).toBe(false)
        }
    })
    it('rejects missing actions and repairs deleted references without dropping other fields', () => {
        const settings = { ...DEFAULT_SETTINGS, sites: { ...defaultSitesSettings(), overrides: [{ pattern: 'example.com', actionId: 'analyze', targetLanguage: 'ja', inputControls: false, autoOpen: false, theme: 'dark' as const }] } }
        expect(settingsSchema.safeParse(settings).success).toBe(true)
        const deleted = { ...settings, actions: settings.actions.filter((item) => item.id !== 'analyze') }
        expect(settingsSchema.safeParse(deleted).success).toBe(false)
        const repaired = reconcileSettingsReferences(deleted)
        expect(repaired.sites.overrides).toEqual([{ pattern: 'example.com', targetLanguage: 'ja', inputControls: false, autoOpen: false, theme: 'dark' }])
        expect(settingsSchema.safeParse(repaired).success).toBe(true)
        expect(settings.sites.overrides[0]?.actionId).toBe('analyze')
    })
})

describe('current optional site themes', () => {
    it('preserves explicit system, light, dark and deliberate omission across the entire current Settings JSON', () => {
        const overrides = [{ pattern: 'inherit.example', inputControls: false }, ...THEMES.map(theme => ({ pattern: `${theme}.example`, theme, autoOpen: false }))]
        const settings = { ...DEFAULT_SETTINGS, sites: { ...defaultSitesSettings(), overrides } }
        const parsed = settingsSchema.parse(JSON.parse(JSON.stringify(settings)))
        expect(parsed).toEqual(settings)
        expect(parsed.sites.overrides[0]).not.toHaveProperty('theme')
        expect(parsed.appearance).toEqual(DEFAULT_SETTINGS.appearance)
        expect(parsed.schemaVersion).toBe(3)
    })
    it('rejects a fourth persistent state and wrong types rather than silently dropping or defaulting them', () => {
        for (const theme of [null, '', 'inherit', 'LIGHT', 'Dark', 'auto', 1, true, {}, []]) {
            const override = { pattern: 'example.com', theme }
            expect(siteOverrideSchema.safeParse(override).success, JSON.stringify(theme)).toBe(false)
            expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, sites: { ...defaultSitesSettings(), overrides: [override] } }).success).toBe(false)
        }
        const { theme: omittedGlobalTheme, ...appearance } = DEFAULT_SETTINGS.appearance
        expect(omittedGlobalTheme).toBe('system')
        expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, appearance }).success).toBe(false)
    })
    it('retains the full ordered 200-entry theme list and rejects capacity or duplicate violations atomically', () => {
        const overrides = Array.from({ length: MAX_SITE_RULES }, (_, index) => ({ pattern: `site${index}.example`, theme: THEMES[index % THEMES.length], inputControls: false }))
        const sites = { ...defaultSitesSettings(), overrides }
        expect(sitesSettingsSchema.parse(sites)).toEqual(sites)
        expect(sitesSettingsSchema.safeParse({ ...sites, overrides: [...overrides, { pattern: 'extra.example', theme: 'light' }] }).success).toBe(false)
        expect(sitesSettingsSchema.safeParse({ ...sites, overrides: [...overrides.slice(1), { pattern: 'site1.example', theme: 'dark', autoOpen: true }] }).success).toBe(false)
        expect(sites.overrides).toEqual(overrides)
    })
})
