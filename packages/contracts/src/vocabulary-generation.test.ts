import { describe, expect, it } from 'vitest'
import { actionSettingsSchema, defaultActions, MAX_ACTIONS } from './actions'
import { DEFAULT_SETTINGS, parseStoredSettings, settingsSchema } from './settings-schema'
import { VOCABULARY_QUICK_REQUEST_TYPES, vocabularyGenerationWordsSchema, vocabularyQuickResponseSchema, vocabularyRequestSchema, vocabularyResponseSchema } from './vocabulary'
import { MAX_VOCABULARY_GENERATION_WORDS } from './vocabulary-generation-limits'

const word = { id: 'v1', term: 'ice cream', sourceLanguage: 'en', reviewCount: 3 }
const response = (items: unknown[]) => ({ version: 1, type: 'vocabulary.generation.words', payload: { items } })

describe('vocabulary writing contracts', () => {
    it('keeps the four defaults and appends two fixed writing actions', () => {
        const actions = defaultActions()
        expect(actions.map(({ id, name }) => [id, name])).toEqual([
            ['translate', 'Translate'], ['polish', 'Polish'], ['summarize', 'Summarize'], ['analyze', 'Analyze'],
            ['big-bang', 'Big Bang'], ['make-sentences', 'Make Sentences'],
        ])
        for (const action of actions.slice(4)) {
            expect(actionSettingsSchema.parse(action)).toEqual({ ...action, outputRenderingFormat: 'inherit', overrides: [] })
            expect(actionSettingsSchema.safeParse({ ...action, kind: 'custom', userTemplate: '{{text}}' }).success).toBe(false)
            expect(actionSettingsSchema.safeParse({ ...action, id: 'other' }).success).toBe(false)
            expect(actionSettingsSchema.safeParse({ ...action, systemTemplate: 'rules' }).success).toBe(false)
            expect(actionSettingsSchema.safeParse({ ...action, userTemplate: '{{text}}' }).success).toBe(false)
        }
    })
    it('does not inject deletable actions into current settings or require a version change', () => {
        const settings = { ...DEFAULT_SETTINGS, actions: defaultActions().slice(0, 4) }
        expect(parseStoredSettings(settings)).toEqual(settings)
        expect(settingsSchema.parse(JSON.parse(JSON.stringify(settings)))).toEqual(settings)
        const custom = (id: number) => ({ id: `custom-${id}`, name: 'Custom', kind: 'custom' as const, userTemplate: '{{text}}', outputRenderingFormat: 'inherit' as const, overrides: [] })
        expect(settingsSchema.safeParse({ ...settings, actions: [defaultActions()[0], ...Array.from({ length: MAX_ACTIONS - 1 }, (_, id) => custom(id))] }).success).toBe(true)
        expect(settingsSchema.safeParse({ ...settings, actions: [defaultActions()[0], ...Array.from({ length: MAX_ACTIONS }, (_, id) => custom(id))] }).success).toBe(false)
    })
    it('accepts only a parameterless preview request and excludes it from the Quick API', () => {
        const request = { version: 1, type: 'vocabulary.generation.words' }
        expect(vocabularyRequestSchema.safeParse(request).success).toBe(true)
        for (const extra of [{ payload: {} }, { limit: 3 }, { query: 'term' }, { url: 'https://example.com' }]) expect(vocabularyRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false)
        expect(VOCABULARY_QUICK_REQUEST_TYPES).toEqual(['vocabulary.collect', 'vocabulary.lookup', 'vocabulary.forget', 'vocabulary.match'])
        expect(vocabularyQuickResponseSchema.safeParse(response([word])).success).toBe(false)
    })
    it.each([0, 1, MAX_VOCABULARY_GENERATION_WORDS])('accepts a complete white-listed %i-word projection', (count) => {
        const items = Array.from({ length: count }, (_, i) => ({ ...word, id: `v${i}`, term: `term ${i}` }))
        expect(vocabularyResponseSchema.parse(response(items))).toEqual(response(items))
    })
    it('rejects oversized, incomplete, duplicate and private-field projections as a whole', () => {
        const invalid = [
            Array.from({ length: 11 }, (_, i) => ({ ...word, id: `v${i}`, term: `term ${i}` })),
            [word, { ...word, id: 'v2', term: 'ICE CREAM' }], [word, { ...word, term: 'other' }],
            [{ ...word, term: 'ice  cream' }], [{ ...word, term: 'e\u0301' }], [{ ...word, term: 'a'.repeat(101) }],
            [{ ...word, reviewCount: -1 }], [{ ...word, sourceLanguage: 'made-up' }],
            [{ ...word, description: 'private explanation' }], [{ ...word, updatedAt: 100 }],
            [{ id: 'v1', term: 'word', sourceLanguage: 'en' }],
        ]
        for (const items of invalid) {
            expect(vocabularyResponseSchema.safeParse(response(items)).success, JSON.stringify(items)).toBe(false)
            expect(vocabularyGenerationWordsSchema.safeParse(items).success).toBe(false)
        }
    })
})
