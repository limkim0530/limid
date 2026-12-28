import { describe, expect, it } from 'vitest'
import { autoTargetsSchema, languageCodeSchema, translationLanguageSchema } from './language'
import { DEFAULT_SETTINGS, parseStoredSettings, projectWorkbenchSettings } from './settings-schema'
import { projectSettings } from './settings'
import { translationClientMessageV1Schema } from './translation-port'
import { workbenchSessionSchema, workbenchSnapshotSchema } from './workbench'
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, readBackup } from './backup'

const pair = { first: 'zh-Hans', second: 'en' }
const payload = { text: '设备', sourceLanguage: 'auto', targetLanguage: 'auto', actionId: 'translate', autoTargets: pair }
const request = (value: unknown) => translationClientMessageV1Schema.safeParse({ version: 1, type: 'translation.start', requestId: 'r', payload: value }).success

describe('current language contracts', () => {
    it('initializes current defaults and projects independent complete language pairs', () => {
        const settings = parseStoredSettings(undefined)
        expect(settings.schemaVersion).toBe(3)
        expect(settings.translation).toEqual({ sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: pair })
        const page = projectSettings(settings), panel = projectWorkbenchSettings(settings)
        page.translation.autoTargets.first = 'fr'
        panel.translation.autoTargets.second = 'ja'
        expect(settings.translation.autoTargets).toEqual(pair)
    })
    it.each([{ first: 'auto', second: 'en' }, { first: 'und', second: 'en' }, { first: 'en-US', second: 'en-GB' }, { first: 'zh-Hans', second: 'zh-Hant' }])('rejects a non-concrete or same-language pair %j', value => {
        expect(autoTargetsSchema.safeParse(value).success).toBe(false)
    })
    it('requires the captured pair only for an automatic target and restricts source hints to words', () => {
        expect(request(payload)).toBe(true)
        expect(request({ ...payload, autoTargets: undefined })).toBe(false)
        expect(request({ ...payload, targetLanguage: 'en' })).toBe(false)
        expect(request({ ...payload, targetLanguage: 'en', autoTargets: undefined })).toBe(true)
        expect(request({ ...payload, lookupSourceLanguage: 'en' })).toBe(false)
        expect(request({ ...payload, wordLookup: 'details', lookupSourceLanguage: 'en' })).toBe(false)
        expect(request({ ...payload, providerId: 'p', modelId: 'm', wordLookup: 'details', lookupSourceLanguage: 'en' })).toBe(true)
    })
    it('keeps result metadata concrete and its confidence consistent', () => {
        expect(languageCodeSchema.safeParse('und').success).toBe(false)
        for (const targetLanguage of ['auto', 'und']) expect(translationLanguageSchema.safeParse({ targetLanguage, sourceKind: 'unknown' }).success).toBe(false)
        expect(translationLanguageSchema.safeParse({ targetLanguage: 'en', sourceKind: 'unknown', sourceLanguage: 'zh' }).success).toBe(false)
        for (const sourceKind of ['detected', 'context']) {
            expect(translationLanguageSchema.safeParse({ targetLanguage: 'en', sourceKind, sourceLanguage: 'zh' }).success).toBe(true)
            expect(translationLanguageSchema.safeParse({ targetLanguage: 'en', sourceKind }).success).toBe(false)
        }
    })
    it('round-trips an automatic window with its actual result language without accepting old formats', () => {
        const snapshot = { ...payload, result: 'Device', status: 'completed', outputRenderingFormat: 'text', language: { targetLanguage: 'en', sourceLanguage: 'zh-Hans', sourceKind: 'assumed' } }
        expect(workbenchSessionSchema.parse(JSON.parse(JSON.stringify({ schemaVersion: 2, draft: snapshot }))).draft).toEqual(snapshot)
        expect(workbenchSnapshotSchema.safeParse({ ...snapshot, language: undefined }).success).toBe(false)
        expect(workbenchSnapshotSchema.safeParse({ ...snapshot, language: { ...snapshot.language, targetLanguage: 'auto' } }).success).toBe(false)
        expect(workbenchSessionSchema.safeParse({ schemaVersion: 1, draft: snapshot }).success).toBe(false)
        expect(() => parseStoredSettings({ ...DEFAULT_SETTINGS, schemaVersion: 2 })).toThrow()
    })
    it('round-trips only current backup 2 settings, including the automatic pair', () => {
        const file = { format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, exportedAt: '2026-12-10T00:00:00Z', appVersion: '0.1.0', includesApiKeys: false, settings: DEFAULT_SETTINGS }
        expect(readBackup(JSON.parse(JSON.stringify(file)))).toEqual({ ok: true, file })
        expect(readBackup({ ...file, formatVersion: 1 })).toEqual({ ok: false, reason: 'backup-unsupported' })
    })
})
