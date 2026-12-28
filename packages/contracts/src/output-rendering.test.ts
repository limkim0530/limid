import { describe, expect, it } from 'vitest'
import { actionSettingsSchema, defaultActions } from './actions'
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, readBackup } from './backup'
import { historyItemV1Schema } from './history'
import { OUTPUT_RENDERING_FORMATS } from './output-rendering'
import { DEFAULT_SETTINGS, parseStoredSettings, reconcileSettingsReferences } from './settings-schema'
import { translationClientMessageV1Schema, translationResolutionSchema } from './translation-port'
import { workbenchSessionSchema, workbenchSnapshotSchema } from './workbench'

const history = {
    schemaVersion: 1, id: 'h', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2,
    text: 'The bank is open.', result: '**Meaning**', outputRenderingFormat: 'inherit', favorite: true,
    sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', actionName: 'Translate',
    providerId: 'p', providerName: 'Provider', modelId: 'm', surface: 'workbench',
    contextualLookup: { start: 4, end: 8 }, resultTruncated: false,
}
const snapshot = { text: history.text, result: history.result, sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', outputRenderingFormat: 'inherit', status: 'completed', contextualLookup: { start: 4, end: 8 } }
const resolution = { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p', modelId: 'm', actionId: 'translate', outputRenderingFormat: 'inherit', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] }
const boundaries = [
    { name: 'action', schema: actionSettingsSchema, value: defaultActions()[0]! },
    { name: 'resolution', schema: translationResolutionSchema, value: resolution },
    { name: 'history', schema: historyItemV1Schema, value: history },
    { name: 'snapshot', schema: workbenchSnapshotSchema, value: snapshot },
]
const file = { format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, exportedAt: '2026-11-15T23:00:00.000Z', appVersion: '0.1.0', includesApiKeys: false, settings: DEFAULT_SETTINGS, history: [history] }

describe('current output format boundaries', () => {
    for (const { name, schema, value } of boundaries) {
        it.each(OUTPUT_RENDERING_FORMATS)(`${name} retains %s and strips unknown metadata`, format => {
            const parsed = schema.parse({ ...value, outputRenderingFormat: format, effectiveFormat: 'text', secret: 'stripped' })
            expect(parsed.outputRenderingFormat).toBe(format)
            expect(parsed).not.toHaveProperty('effectiveFormat')
            expect(parsed).not.toHaveProperty('secret')
        })
        it.each([undefined, null, false, true, 0, 1, {}, [], '', 'text ', 'Text', 'Markdown', 'latex', 'global'])(`${name} rejects invalid format %j`, outputRenderingFormat => {
            const candidate = { ...value, outputRenderingFormat }
            expect(schema.safeParse(candidate).success).toBe(false)
            expect(candidate.outputRenderingFormat).toEqual(outputRenderingFormat)
        })
        it(`${name} rejects the actual missing field`, () => {
            const candidate = { ...value }
            Reflect.deleteProperty(candidate, 'outputRenderingFormat')
            expect(schema.safeParse(candidate).success).toBe(false)
        })
    }
    it('creates defaults and preserves saved choices during Settings reconciliation', () => {
        expect(defaultActions().map(action => action.outputRenderingFormat)).toEqual(['inherit', 'inherit', 'inherit', 'inherit', 'inherit', 'inherit'])
        const choices = defaultActions().slice(0, 2).map((action, index) => ({ ...action, outputRenderingFormat: index ? 'markdown' as const : 'text' as const }))
        const settings = parseStoredSettings({ ...DEFAULT_SETTINGS, actions: choices })
        const reconciled = reconcileSettingsReferences(settings)
        expect(reconciled.actions.map(action => [action.id, action.outputRenderingFormat])).toEqual([['translate', 'text'], ['polish', 'markdown']])
        expect(parseStoredSettings(undefined).actions.every(action => action.outputRenderingFormat === 'inherit')).toBe(true)
        const missing = { ...choices[0] }
        Reflect.deleteProperty(missing, 'outputRenderingFormat')
        expect(() => parseStoredSettings({ ...DEFAULT_SETTINGS, actions: [missing] })).toThrow()
        expect(missing).not.toHaveProperty('outputRenderingFormat')
    })
    it('requires the field on present session drafts and pending snapshots without repairing them', () => {
        const missing = { ...snapshot }
        Reflect.deleteProperty(missing, 'outputRenderingFormat')
        expect(workbenchSessionSchema.safeParse({ schemaVersion: 2, draft: missing }).success).toBe(false)
        expect(workbenchSessionSchema.safeParse({ schemaVersion: 2, pending: { id: 'pending', createdAt: 1, snapshot: missing } }).success).toBe(false)
        expect(workbenchSessionSchema.safeParse({ schemaVersion: 2 }).success).toBe(true)
        expect(missing).not.toHaveProperty('outputRenderingFormat')
    })
    it.each(['settings', 'history'] as const)('rejects a bad %s block in a complete backup before block selection', block => {
        for (const invalid of [undefined, null, 'latex']) {
            const candidate = structuredClone(file)
            const target = block === 'settings' ? candidate.settings.actions[0]! : candidate.history[0]!
            Reflect.set(target, 'outputRenderingFormat', invalid)
            const before = structuredClone(candidate)
            expect(readBackup(candidate)).toEqual({ ok: false, reason: 'backup-invalid' })
            expect(candidate).toEqual(before)
        }
    })
    it.each(OUTPUT_RENDERING_FORMATS)('round trips %s in current Settings and History backups', format => {
        const candidate = { ...file, settings: { ...DEFAULT_SETTINGS, actions: defaultActions().map(action => ({ ...action, outputRenderingFormat: format })) }, history: [{ ...history, outputRenderingFormat: format }] }
        const result = readBackup(JSON.parse(JSON.stringify(candidate)))
        expect(result.ok).toBe(true)
        if (result.ok) expect(result.file).toEqual(candidate)
    })
    it('strips a forged start format while retaining the runnable range', () => {
        const payload = { text: snapshot.text, sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', contextualLookup: snapshot.contextualLookup, outputRenderingFormat: 'markdown' }
        const message = translationClientMessageV1Schema.parse({ version: 1, type: 'translation.start', requestId: 'r', payload })
        expect(message).not.toHaveProperty('payload.outputRenderingFormat')
        expect(message).toMatchObject({ payload: { contextualLookup: { start: 4, end: 8 } } })
    })
})
