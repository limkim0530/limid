import { describe, expect, it } from 'vitest'
import { actionSettingsSchema, defaultActions } from './actions'
import { backupFileV1Schema } from './backup'
import { parseStoredSettings, settingsSchema } from './settings-schema'

describe('immutable built-in configuration names', () => {
    it.each(defaultActions())('requires the canonical name for $id after trimming', action => {
        expect(actionSettingsSchema.parse({ ...action, name: ` ${action.name} ` }).name).toBe(action.name)
        for (const name of ['Renamed', '翻译', action.name.toLowerCase()]) {
            const invalid = { ...action, name }
            const before = structuredClone(invalid)
            const parsed = actionSettingsSchema.safeParse(invalid)
            expect(parsed.success).toBe(false)
            if (parsed.success) throw new Error('Renamed built-in was accepted')
            expect(parsed.error.issues).toContainEqual(expect.objectContaining({ path: ['name'], params: { reason: 'builtin-name-fixed' } }))
            expect(invalid).toEqual(before)
            const settings = { ...parseStoredSettings(undefined), actions: defaultActions().map(item => item.id === action.id ? invalid : item) }
            expect(settingsSchema.safeParse(settings).success).toBe(false)
            expect(backupFileV1Schema.safeParse({ format: 'limid-backup', formatVersion: 2, appVersion: '0.1.0', exportedAt: new Date(0).toISOString(), includesApiKeys: false, settings }).success).toBe(false)
        }
    })

    it.each(['custom', '__proto__', 'constructor', 'toString'])('accepts ordinary user names on custom ID %s', id => {
        for (const name of ['Translate', '翻译', 'Big Bang', 'MiXeD 中文']) {
            expect(actionSettingsSchema.parse({ id, name, kind: 'custom', outputRenderingFormat: 'markdown', overrides: [], userTemplate: '{{text}}' }).name).toBe(name)
        }
    })

    it('keeps formats, overrides and independent default objects configurable', () => {
        const actions = defaultActions()
        for (const action of actions) {
            expect(actionSettingsSchema.parse({ ...action, outputRenderingFormat: 'text', overrides: [{ providerId: 'p', modelId: 'm', generationPreferences: { reasoning: { mode: 'provider-default' } } }] })).toMatchObject({ name: action.name, outputRenderingFormat: 'text' })
        }
        actions[0]!.name = 'Deliberately invalid independent copy'
        actions[1]!.overrides.push({ providerId: 'p', modelId: 'm', generationPreferences: { reasoning: { mode: 'provider-default' } } })
        expect(defaultActions()[0]!.name).toBe('Translate')
        expect(defaultActions().every(action => action.overrides.length === 0)).toBe(true)
    })
})
