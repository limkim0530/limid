import type { ProviderSettings } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { appendDiscoveredModels, discoveredModelSlots, isPristineModelPlaceholder } from './append-discovered-models'

const empty = (): ProviderSettings => ({
    id: 'draft', name: '', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://example.com/v1', apiKey: '', defaultModelId: '',
    models: [{ id: '', generationPreferences: { reasoning: { mode: 'provider-default' } } }],
})
const configured = (count = 1): ProviderSettings => ({ ...empty(), defaultModelId: 'model-0', models: Array.from({ length: count }, (_, index) => ({ id: `model-${index}`, generationPreferences: { reasoning: { mode: 'provider-default' } } })) })

describe('append discovered IDs to the latest model draft', () => {
    it('replaces only the pristine factory placeholder, uses service order and sets the first new default', () => {
        const provider = empty(); const before = structuredClone(provider)
        const result = appendDiscoveredModels(provider, ['A', 'a', 'third', 'A'], new Set(['third', 'a', 'outside', 'A']))
        expect(result).toEqual({ kind: 'added', firstAddedIndex: 0, provider: { ...provider, defaultModelId: 'A', models: ['A', 'a', 'third'].map(id => ({ id, generationPreferences: { reasoning: { mode: 'provider-default' } } })) } })
        expect(provider).toEqual(before)
        if (result.kind === 'added') expect(result.provider.models[0]?.generationPreferences).not.toBe(result.provider.models[1]?.generationPreferences)
    })
    it('preserves configured parameters, capabilities, object identity and a legal default', () => {
        const provider = configured()
        provider.models[0]!.generationPreferences = { reasoning: { mode: 'disabled' }, temperature: 0.3, maxOutputTokens: 1000 }
        provider.models[0]!.capabilities = { parameterStyle: 'none', reasoning: { kind: 'unsupported' }, temperature: { supported: true, min: 0, max: 2 } }
        const before = structuredClone(provider)
        const result = appendDiscoveredModels(provider, ['model-0', 'new', 'NEW'], new Set(['model-0', 'NEW', 'new']))
        expect(result.kind).toBe('added')
        if (result.kind !== 'added') throw new Error('Expected additions')
        expect(result.firstAddedIndex).toBe(1); expect(result.provider.defaultModelId).toBe('model-0')
        expect(result.provider.models[0]).toBe(provider.models[0]); expect(result.provider.models[0]).toEqual(before.models[0])
        for (const model of result.provider.models.slice(1)) {
            expect(model.generationPreferences).toEqual({ reasoning: { mode: 'provider-default' } }); expect(model).not.toHaveProperty('capabilities')
        }
        expect(provider).toEqual(before)
    })
    it.each(['temperature', 'reasoning', 'capabilities', 'whitespace-id', 'default-reference', 'second-empty'])('never removes non-pristine empty rows with %s', difference => {
        const provider = empty()
        if (difference === 'temperature') provider.models[0]!.generationPreferences.temperature = 0.5
        if (difference === 'reasoning') provider.models[0]!.generationPreferences.reasoning = { mode: 'disabled' }
        if (difference === 'capabilities') provider.models[0]!.capabilities = { parameterStyle: 'none', reasoning: { kind: 'unsupported' }, temperature: { supported: false } }
        if (difference === 'whitespace-id') provider.models[0]!.id = ' '
        if (difference === 'default-reference') provider.defaultModelId = 'missing'
        if (difference === 'second-empty') provider.models.push({ id: '', generationPreferences: { reasoning: { mode: 'provider-default' } } })
        expect(isPristineModelPlaceholder(provider)).toBe(false)
        const result = appendDiscoveredModels(provider, ['new'], new Set(['new']))
        if (result.kind !== 'added') throw new Error('Expected addition')
        expect(result.provider.models.slice(0, -1)).toEqual(provider.models)
        expect(result.provider.defaultModelId).toBe(provider.defaultModelId)
    })
    it('trims only for exact configured-ID comparison, without changing manual spelling', () => {
        const provider = configured(); provider.models[0]!.id = ' model-0 '; provider.defaultModelId = ' model-0 '
        const result = appendDiscoveredModels(provider, ['model-0', 'Model-0'], new Set(['model-0', 'Model-0']))
        if (result.kind !== 'added') throw new Error('Expected case-distinct addition')
        expect(result.provider.models.map(model => model.id)).toEqual([' model-0 ', 'Model-0'])
        expect(result.provider.defaultModelId).toBe(' model-0 ')
    })
    it.each([49, 50])('rejects an over-capacity selection atomically for %s configured models', count => {
        const provider = configured(count); const before = structuredClone(provider)
        expect(appendDiscoveredModels(provider, ['a', 'b'], new Set(['a', 'b']))).toEqual({ kind: 'capacity' })
        expect(provider).toEqual(before)
        if (count === 49) expect(appendDiscoveredModels(provider, ['a'], new Set(['a'])).kind).toBe('added')
    })
    it('has 50 usable slots for a pristine placeholder, and rejects selection 51 without partial addition', () => {
        const provider = empty(); const ids = Array.from({ length: 51 }, (_, index) => `new-${index}`)
        expect(discoveredModelSlots(provider)).toBe(50)
        expect(appendDiscoveredModels(provider, ids, new Set(ids))).toEqual({ kind: 'capacity' })
        expect(appendDiscoveredModels(provider, ids, new Set(ids.slice(0, 50))).kind).toBe('added')
    })
    it('an already configured or outside-result selection causes no edit, even at full capacity', () => {
        expect(appendDiscoveredModels(configured(50), ['model-0'], new Set(['model-0', 'outside']))).toEqual({ kind: 'unchanged' })
        expect(appendDiscoveredModels(empty(), ['new'], new Set())).toEqual({ kind: 'unchanged' })
    })
    it('uses latest manual IDs and count rather than the Provider at discovery time', () => {
        const provider = configured(48)
        provider.models.push({ id: 'new-a', generationPreferences: { reasoning: { mode: 'disabled' } } })
        const result = appendDiscoveredModels(provider, ['new-a', 'new-b'], new Set(['new-a', 'new-b']))
        if (result.kind !== 'added') throw new Error('Expected one latest addition')
        expect(result.firstAddedIndex).toBe(49); expect(result.provider.models.length).toBe(50)
        expect(result.provider.models[48]).toBe(provider.models[48]); expect(result.provider.models[49]?.id).toBe('new-b')
    })
})
