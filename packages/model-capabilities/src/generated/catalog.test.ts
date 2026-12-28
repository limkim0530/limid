import { PROVIDER_PROTOCOLS, remoteCatalogSnapshotSchema, type ProviderProtocol } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { supportsImageInput } from '../image-input'
import { resolveCapabilities } from '../resolve-capabilities'
import { validatePreferences } from '../validate-preferences'
import json from './catalog.json'

/** The catalog the extension ships. These have to hold after every `pnpm sync-catalog`. */
const packaged = remoteCatalogSnapshotSchema.parse(json)
const catalogs = { packaged }
const { entries } = packaged.catalog
const resolve = (protocol: ProviderProtocol, modelId: string) => resolveCapabilities({ protocol, modelId, catalogs })
const claude = (modelId: string) => resolve('anthropic-messages', modelId).capabilities
const gemini = (modelId: string) => resolve('gemini-generate-content', modelId).capabilities

/** What the hand-written catalog covered until 2026-12-27; models are never dropped, so these stay known. */
const KNOWN: Record<ProviderProtocol, string[]> = {
    'openai-chat': ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'o3', 'o3-mini', 'o4-mini', 'o4-mini-2025-04-16', 'gpt-5', 'gpt-5-mini', 'gpt-5-mini-2025-08-07', 'gpt-5-nano', 'gpt-5.1',
        'deepseek-chat', 'deepseek-reasoner', 'qwen3-max', 'qwen3-235b-a22b', 'qwen-plus', 'qwen-plus-latest'],
    'openai-responses': ['gpt-4o', 'gpt-4.1', 'o3', 'o3-pro', 'o4-mini', 'gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-5.1', 'gpt-5-codex', 'gpt-5-pro'],
    'anthropic-messages': ['claude-fable-5', 'claude-fable-5-1', 'claude-mythos-5', 'claude-mythos-5-1', 'claude-mythos-5-2', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-4-5',
        'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-sonnet-4-5', 'claude-sonnet-4-5-20250929', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001'],
    'gemini-generate-content': ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-3.1-pro-preview', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
}

describe('packaged catalog', () => {
    it('names every model once per protocol and is dated by its download', () => {
        for (const protocol of PROVIDER_PROTOCOLS) {
            const ids = entries.filter((entry) => entry.protocol === protocol).map((entry) => entry.modelPattern.toLowerCase())
            expect(ids.length, protocol).toBeGreaterThan(0)
            expect(new Set(ids).size, protocol).toBe(ids.length)
        }
        expect(packaged.catalog.catalogVersion).toBe(packaged.fetchedAt.slice(0, 10))
        expect(packaged).not.toHaveProperty('etag')
    })

    it.each(PROVIDER_PROTOCOLS)('still knows every %s model the hand-written catalog covered', (protocol) => {
        for (const id of KNOWN[protocol]) expect(resolve(protocol, id).source, id).toEqual({ kind: 'builtin', catalogVersion: packaged.catalog.catalogVersion })
    })

    it('knows models released after that catalog', () => {
        for (const id of ['gpt-5.6', 'glm-5.3', 'kimi-k2.6', 'grok-4.7', 'deepseek-v4-flash']) expect(resolve('openai-chat', id).isUnknownModel, id).toBe(false)
        for (const id of ['gpt-5.3-codex', 'grok-4.7']) expect(resolve('openai-responses', id).isUnknownModel, id).toBe(false)
    })

    it('leaves private and foreign models unknown', () => {
        expect(resolve('openai-chat', 'my-private-model-7b').isUnknownModel).toBe(true)
        expect(resolve('openai-chat', 'claude-opus-5').isUnknownModel).toBe(true)
        expect(resolve('anthropic-messages', 'gpt-4o').isUnknownModel).toBe(true)
        expect(resolve('openai-chat', 'gpt-5.3-codex').isUnknownModel).toBe(true)
    })

    it('does not offer to turn thinking off on the Claude models that reject it', () => {
        for (const id of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-fable-5-1', 'claude-mythos-5-2']) {
            expect(claude(id), id).toMatchObject({ reasoning: { kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'], canDisable: false }, temperature: { supported: false }, parameterStyle: 'anthropic.adaptive-effort' })
        }
        for (const id of ['claude-opus-5', 'claude-sonnet-5']) expect(claude(id).reasoning, id).toMatchObject({ canDisable: true })
    })

    it('gives each Claude family its own way of thinking', () => {
        expect(claude('claude-sonnet-4-6')).toMatchObject({
            reasoning: { kind: 'effort', values: ['low', 'medium', 'high', 'max'] }, temperature: { supported: true, min: 0, max: 1 }, constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }],
        })
        for (const id of ['claude-haiku-4-5-20251001', 'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-opus-4-5-20251101']) {
            expect(claude(id), id).toMatchObject({ reasoning: { kind: 'budget', minTokens: 1_024, maxTokens: 32_000, canDisable: true }, maxOutputTokens: { min: 1, max: 64_000 }, parameterStyle: 'anthropic.thinking-budget' })
        }
    })

    it('gives each Gemini family its own way of thinking', () => {
        expect(gemini('gemini-3.8-flash')).toMatchObject({ reasoning: { kind: 'effort', values: ['low', 'medium', 'high'], canDisable: false }, temperature: { supported: false }, parameterStyle: 'gemini.thinking-level' })
        expect(gemini('gemini-3.5-flash').reasoning).toMatchObject({ values: ['minimal', 'low', 'medium', 'high'] })
        expect(gemini('gemini-2.5-pro')).toMatchObject({ reasoning: { kind: 'budget', minTokens: 128, maxTokens: 32_768, canDisable: false }, temperature: { supported: true, max: 2 } })
        expect(gemini('gemini-2.5-flash-lite').reasoning).toMatchObject({ kind: 'budget', minTokens: 512, canDisable: true })
    })

    it('keeps the temperature of gpt-5.1 with reasoning off and drops it once an effort is chosen', () => {
        for (const protocol of ['openai-chat', 'openai-responses'] as const) {
            const { capabilities } = resolve(protocol, 'gpt-5.1')
            for (const reasoning of [{ mode: 'disabled' }, { mode: 'provider-default' }, { mode: 'effort', value: 'none' }] as const) {
                const result = validatePreferences({ reasoning, temperature: 0.4 }, capabilities)
                expect(result.effective.temperature, `${protocol} ${reasoning.mode}`).toBe(0.4)
                expect(result.warnings).toEqual([])
            }
            const low = validatePreferences({ reasoning: { mode: 'effort', value: 'low' }, temperature: 0.4 }, capabilities)
            expect(low.effective).toEqual({ reasoning: { mode: 'effort', value: 'low' } })
            expect(low.warnings).toEqual([expect.objectContaining({ code: 'CONFLICTING_OPTION', field: 'temperature' })])
        }
    })

    it('says which models read pictures', () => {
        for (const [protocol, id] of [['openai-chat', 'gpt-4o-mini'], ['openai-responses', 'gpt-5.1'], ['anthropic-messages', 'claude-haiku-4-5-20251001'], ['anthropic-messages', 'claude-mythos-5'], ['gemini-generate-content', 'gemini-2.5-pro']] as const) {
            expect(supportsImageInput(protocol, id, catalogs), id).toBe(true)
        }
        expect(supportsImageInput('openai-chat', 'o3-mini', catalogs)).toBe(false)
        expect(supportsImageInput('openai-chat', 'my-own-model', catalogs)).toBeUndefined()
    })
})
