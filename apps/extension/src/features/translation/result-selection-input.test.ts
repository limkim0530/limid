import { describe, expect, it } from 'vitest'
import { resultSelectionInput } from './result-selection-input'
import type { TranslationViewState } from './use-translation'

describe('selected result request origin and language', () => {
    const result: TranslationViewState = { status: 'completed', text: 'An English phrase', outputRenderingFormat: 'markdown', input: {
        text: '父原文', sourceLanguage: 'zh-Hans', targetLanguage: 'ja', actionId: 'polish', contextualLookup: { start: 0, end: 1 },
        providerId: 'parent-input', modelId: 'parent-model', lookupSourceLanguage: 'ja', wordLookup: 'details', settingsRevision: 7,
    } }
    it('uses the result resolution and current language pair, excluding parent lookup and unrun draft choices', () => {
        const resolution = { language: { targetLanguage: 'en', sourceKind: 'detected' as const }, providerId: 'resolved', modelId: 'resolved-model', actionId: 'translate', outputRenderingFormat: 'markdown' as const, effectivePreferences: { reasoning: { mode: 'provider-default' as const } }, warnings: [] }
        expect(resultSelectionInput('An English phrase', { ...result, resolution }, { providerId: 'draft', modelId: 'draft-model', autoTargets: { first: 'fr', second: 'de' } })).toEqual({
            text: 'An English phrase', sourceLanguage: 'auto', targetLanguage: 'auto', actionId: 'translate', providerId: 'resolved', modelId: 'resolved-model', autoTargets: { first: 'fr', second: 'de' },
        })
    })
    it('keeps parent identifiers even if removed from current settings; fallback is only for an unknown origin', () => {
        expect(resultSelectionInput('phrase', result, { providerId: 'new', modelId: 'new-model' })).toMatchObject({ providerId: 'parent-input', modelId: 'parent-model' })
        const unknown = { ...result }; delete unknown.input
        expect(resultSelectionInput('phrase', unknown, { providerId: 'new', modelId: 'new-model' })).toMatchObject({ providerId: 'new', modelId: 'new-model' })
    })
})
