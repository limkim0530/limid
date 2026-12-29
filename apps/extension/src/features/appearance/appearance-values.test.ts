import { APPEARANCE_DENSITIES, APPEARANCE_FONT_SIZES, appearancePreferencesSchema, CARD_OPACITY_MAX, CARD_OPACITY_MIN, DEFAULT_CARD_OPACITY, defaultAppearanceSettings } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { DEFAULT_APPEARANCE_PREFERENCES, DEFAULT_UI_APPEARANCE, DENSITIES, FONT_SIZES, parseAppearancePreferences } from './appearance-values'

describe('type-only appearance parser', () => {
    it('mirrors the actual current enums and initial values', () => {
        expect(FONT_SIZES).toEqual(APPEARANCE_FONT_SIZES)
        expect(DENSITIES).toEqual(APPEARANCE_DENSITIES)
        expect(DEFAULT_UI_APPEARANCE).toEqual(defaultAppearanceSettings())
        expect(appearancePreferencesSchema.parse(DEFAULT_APPEARANCE_PREFERENCES)).toEqual(DEFAULT_APPEARANCE_PREFERENCES)
    })
    it.each([null, '#000000', '#ffffff', '#aBcDeF'])('creates a normalized whitelist for %s rather than returning the raw object', (accentColor) => {
        const raw = Object.freeze({ fontSize: 'large', density: 'compact', accentColor, theme: 'dark', language: 'en', secret: { apiKey: 'synthetic' } })
        const parsed = parseAppearancePreferences(raw)
        expect(parsed).toEqual(appearancePreferencesSchema.parse(raw))
        expect(parsed).not.toBe(raw)
        expect(Object.keys(parsed!)).toEqual(['fontSize', 'density', 'accentColor'])
    })
    it('agrees with the actual Schema about the optional card opacity', () => {
        const base = { fontSize: 'default', density: 'comfortable', accentColor: null }
        for (const cardOpacity of [CARD_OPACITY_MIN - 1, CARD_OPACITY_MIN, 71, DEFAULT_CARD_OPACITY, CARD_OPACITY_MAX, CARD_OPACITY_MAX + 1, 80.5, Number.NaN, Infinity, '80', null, true, [], {}]) {
            const raw = { ...base, cardOpacity }, expected = appearancePreferencesSchema.safeParse(raw)
            expect(parseAppearancePreferences(raw), JSON.stringify(cardOpacity)).toEqual(expected.success ? expected.data : undefined)
        }
    })
    it('agrees with the actual Schema for missing, undefined, invalid enums and malformed RGB', () => {
        const base = { fontSize: 'default', density: 'comfortable', accentColor: null }
        const values: unknown[] = [undefined, null, [], false, {}]
        for (const key of ['fontSize', 'density', 'accentColor']) {
            const absent: Record<string, unknown> = { ...base }
            Reflect.deleteProperty(absent, key)
            values.push(absent)
            for (const value of [undefined, false, 1, 'Large', '#abc', '#abcdef00', '#abcdef\n', '#ABCDEF ', '＃123456']) values.push({ ...base, [key]: value })
        }
        for (const value of values) {
            expect(appearancePreferencesSchema.safeParse(value).success, JSON.stringify(value)).toBe(false)
            expect(parseAppearancePreferences(value), JSON.stringify(value)).toBeUndefined()
        }
    })
})
