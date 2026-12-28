import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, historyItemV1Schema, projectSettings, settingsProjectionV1Schema, settingsSchema, translationClientMessageV1Schema, workbenchSnapshotSchema } from './index'
import { isWordLookupTerm } from './word-lookup'

const payload = { text: 'careful', sourceLanguage: 'auto', targetLanguage: 'en', providerId: 'p', modelId: 'm', actionId: 'translate', wordLookup: 'preview', settingsRevision: 0 }
const request = (extra: Record<string, unknown> = {}) => ({ version: 1, type: 'translation.start', requestId: 'word', payload: { ...payload, ...extra } })

describe('word lookup contracts', () => {
    it('requires the complete current rendering and nonnegative safe revision without filling fields', () => {
        expect(DEFAULT_SETTINGS.rendering).toEqual({ markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false })
        for (const wordHover of [true, false]) {
            const settings = settingsSchema.parse({ ...DEFAULT_SETTINGS, rendering: { markdown: false, wordHover, lookupAutomatically: false, readLookupAloud: false } })
            expect(projectSettings(settings)).toMatchObject({ revision: 0, rendering: { markdown: false, wordHover, lookupAutomatically: false, readLookupAloud: false } })
            expect(settingsSchema.parse(JSON.parse(JSON.stringify(settings)))).toEqual(settings)
        }
        for (const rendering of [{ markdown: true }, { markdown: true, wordHover: null }, { markdown: true, wordHover: 1 }]) expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, rendering }).success).toBe(false)
        const projection = projectSettings(DEFAULT_SETTINGS)
        for (const revision of [undefined, null, -1, .5, Number.MAX_SAFE_INTEGER + 1]) expect(settingsProjectionV1Schema.safeParse({ ...projection, revision }).success).toBe(false)
    })
    it.each(['careful', 'CAFÉ', 'e\u0301cole', 'العربية', '𐐀𐐁', 'a'.repeat(100)])('accepts one original Unicode word: %s', term => {
        expect(isWordLookupTerm(term)).toBe(true)
        expect(translationClientMessageV1Schema.safeParse(request({ text: term })).success).toBe(true)
    })
    it.each(['', ' two', 'two words', 'one-two', '123', '!', 'a\n', 'a\u200b', 'a\ud800', 'a'.repeat(101)])('rejects malformed canonical words: %s', text => expect(translationClientMessageV1Schema.safeParse(request({ text })).success).toBe(false))
    it.each([
        { wordLookup: 'other' }, { settingsRevision: undefined }, { settingsRevision: -1 }, { settingsRevision: Number.MAX_SAFE_INTEGER + 1 },
        { wordLookup: 'details', settingsRevision: 0 }, { wordLookup: undefined, settingsRevision: 0 },
        { actionId: 'polish' }, { actionId: undefined }, { providerId: undefined }, { modelId: undefined }, { contextualLookup: { start: 0, end: 3 } },
    ])('rejects cross-mode dependencies before any worker access: %j', extra => expect(translationClientMessageV1Schema.safeParse(request(extra)).success).toBe(false))
    it('allows ordinary requests and only details in persistent snapshots and history', () => {
        expect(translationClientMessageV1Schema.safeParse(request({ wordLookup: undefined, settingsRevision: undefined, providerId: undefined, modelId: undefined, actionId: undefined, text: 'ordinary long text' })).success).toBe(true)
        const details = { ...payload, wordLookup: 'details', settingsRevision: undefined }
        const snapshot = { ...details, result: 'Word: careful', outputRenderingFormat: 'text', status: 'completed' }
        const history = { ...details, schemaVersion: 1, id: 'h', createdAt: 1, updatedAt: 2, favorite: true, dedupeKey: 'a'.repeat(64), result: snapshot.result, outputRenderingFormat: 'text', actionName: 'Translate', providerName: 'Provider', surface: 'workbench' }
        for (const [schema, row] of [[workbenchSnapshotSchema, snapshot], [historyItemV1Schema, history]] as const) {
            expect(schema.parse(row)).toMatchObject({ wordLookup: 'details' })
            expect(schema.parse({ ...row, settingsRevision: 100 })).not.toHaveProperty('settingsRevision')
            for (const extra of [{ wordLookup: 'preview' }, { text: 'one-two' }, { actionId: 'polish' }, { contextualLookup: { start: 0, end: 3 } }]) expect(schema.safeParse({ ...row, ...extra }).success).toBe(false)
        }
    })
})
