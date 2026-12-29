import { describe, expect, it } from 'vitest'
import { readBackup } from './backup'
import { accentColorSchema, CARD_OPACITY_MAX, CARD_OPACITY_MIN, appearancePreferencesSchema, appearanceSettingsSchema, defaultAppearanceSettings } from './feature-settings'
import { DEFAULT_SETTINGS, parseStoredSettings, projectWorkbenchSettings, settingsSchema } from './settings-schema'

const complete = { fontSize: 'large', density: 'compact', accentColor: '#AbCdEf' }
const invalidColors = ['', '#abc', '#abcdef00', 'abcdef', 'red', 'rgb(1,2,3)', 'url(x)', '#ABCDEF ', ' #ABCDEF', '#abcdef\n', '#abcdef\r\n', '#abcde\n', '#１２３４５６', '#abcdeg', 123, false, {}, [], undefined]

describe('current appearance values', () => {
    it('constructs a complete fresh default and keeps null as the default color', () => {
        const expected = { theme: 'system', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null }
        expect(defaultAppearanceSettings()).toEqual(expected)
        expect(DEFAULT_SETTINGS.appearance).toEqual(expected)
        const first = parseStoredSettings(undefined), second = parseStoredSettings(undefined)
        first.appearance.fontSize = 'large'
        first.appearance.accentColor = '#ff0000'
        expect(second.appearance).toEqual(expected)
        expect(defaultAppearanceSettings()).not.toBe(defaultAppearanceSettings())
    })

    it.each([null, '#000000', '#ffffff', '#ABCDEF', '#aB12Cd'])('preserves or normalizes current color %s', (raw) => {
        expect(accentColorSchema.parse(raw)).toBe(raw === null ? null : raw.toLowerCase())
    })

    it.each(invalidColors)('rejects non-current color %j, including trailing newlines', (raw) => {
        expect(accentColorSchema.safeParse(raw).success).toBe(false)
        const input = { ...structuredClone(DEFAULT_SETTINGS), appearance: { ...DEFAULT_SETTINGS.appearance, accentColor: raw } }
        expect(settingsSchema.safeParse(input).success).toBe(false)
        expect(() => parseStoredSettings(input)).toThrow()
        expect(readBackup({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: false, settings: input }).ok).toBe(false)
    })

    it.each(['fontSize', 'density', 'accentColor'] as const)('requires %s without filling an absent or undefined field', (key) => {
        for (const missing of [true, false]) {
            const input: Record<string, unknown> = { ...complete }
            if (missing) Reflect.deleteProperty(input, key)
            else input[key] = undefined
            expect(appearancePreferencesSchema.safeParse(input).success).toBe(false)
            const settings = { ...structuredClone(DEFAULT_SETTINGS), appearance: { theme: 'system', language: 'auto', ...input } }
            expect(settingsSchema.safeParse(settings).success).toBe(false)
        }
    })

    it.each([
        ['fontSize', ['small', 'Large', '125%', 1.25, null, false, {}]],
        ['density', ['dense', 'Compact', 'default', 0.75, null, false, []]],
    ] as const)('keeps %s a closed enum', (key, values) => {
        for (const value of values) expect(appearancePreferencesSchema.safeParse({ ...complete, [key]: value }).success).toBe(false)
    })

    it('normalizes once and copies only the five Workbench fields while keeping input untouched', () => {
        const input = { ...structuredClone(DEFAULT_SETTINGS), appearance: { theme: 'dark', language: 'zh-CN', ...complete, privateExtra: { apiKey: 'synthetic-extra' } } }
        const before = structuredClone(input)
        const settings = settingsSchema.parse(input)
        const expected = { theme: 'dark', language: 'zh-CN', fontSize: 'large', density: 'compact', accentColor: '#abcdef' }
        expect(settings.appearance).toEqual(expected)
        expect(appearanceSettingsSchema.parse(input.appearance)).toEqual(expected)
        const workbench = projectWorkbenchSettings(settings)
        expect(workbench.appearance).toEqual(expected)
        expect(workbench.appearance).not.toBe(settings.appearance)
        expect(input).toEqual(before)
    })
})

describe('optional background tint', () => {
    const withTint = (backgroundTint?: unknown) => ({ ...structuredClone(DEFAULT_SETTINGS), appearance: { ...DEFAULT_SETTINGS.appearance, ...(backgroundTint === undefined ? {} : { backgroundTint }) } })

    it('keeps settings without a tint exactly as they are', () => {
        const parsed = parseStoredSettings(withTint())
        expect(parsed.appearance).toEqual(DEFAULT_SETTINGS.appearance)
        expect('backgroundTint' in parsed.appearance).toBe(false)
        expect('backgroundTint' in projectWorkbenchSettings(parsed).appearance).toBe(false)
    })

    it('normalizes a tint and gives it to the Workbench and the backup, but not to web page preferences', () => {
        const parsed = parseStoredSettings(withTint('#F9A8D4'))
        expect(parsed.appearance.backgroundTint).toBe('#f9a8d4')
        expect(projectWorkbenchSettings(parsed).appearance.backgroundTint).toBe('#f9a8d4')
        const backup = readBackup({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: false, settings: withTint('#F9A8D4') })
        expect(backup.ok && backup.file.settings?.appearance.backgroundTint).toBe('#f9a8d4')
        expect(appearancePreferencesSchema.parse(parsed.appearance)).toEqual({ fontSize: 'default', density: 'comfortable', accentColor: null })
    })

    it.each([null, ...invalidColors.filter(value => value !== undefined)])('rejects %j instead of treating it as automatic', (raw) => {
        expect(settingsSchema.safeParse(withTint(raw)).success).toBe(false)
    })
})

describe('optional card opacity', () => {
    const withOpacity = (cardOpacity?: unknown) => ({ ...structuredClone(DEFAULT_SETTINGS), appearance: { ...DEFAULT_SETTINGS.appearance, ...(cardOpacity === undefined ? {} : { cardOpacity }) } })

    it('stays absent in settings that were saved without it', () => {
        const parsed = parseStoredSettings(withOpacity())
        expect('cardOpacity' in parsed.appearance).toBe(false)
        expect('cardOpacity' in projectWorkbenchSettings(parsed).appearance).toBe(false)
        expect('cardOpacity' in appearancePreferencesSchema.parse(parsed.appearance)).toBe(false)
    })

    it.each([CARD_OPACITY_MIN, 88, CARD_OPACITY_MAX])('gives %i to the Workbench, web pages and the backup', (value) => {
        const parsed = parseStoredSettings(withOpacity(value))
        expect(projectWorkbenchSettings(parsed).appearance.cardOpacity).toBe(value)
        expect(appearancePreferencesSchema.parse(parsed.appearance)).toEqual({ fontSize: 'default', density: 'comfortable', accentColor: null, cardOpacity: value })
        const backup = readBackup({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: false, settings: withOpacity(value) })
        expect(backup.ok && backup.file.settings?.appearance.cardOpacity).toBe(value)
    })

    it.each([CARD_OPACITY_MIN - 1, CARD_OPACITY_MAX + 1, 80.5, '80', null, Number.NaN])('rejects %j', (raw) => {
        expect(settingsSchema.safeParse(withOpacity(raw)).success).toBe(false)
    })
})
