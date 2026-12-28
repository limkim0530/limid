import type { ProviderProtocol, RemoteCatalogSnapshot } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { CORRECTIONS } from './corrections'
import type { ModelCatalogs } from './find-in-catalogs'
import { findBestMatch, matchesModelPattern } from './match-model'
import { parseRemoteCatalog } from './remote-catalog'
import { resolveCapabilities } from './resolve-capabilities'
import { modelCapabilitiesV1Schema, modelCapabilityOverrideSchema, type ModelCapabilitiesV1, type ModelCapabilityOverride } from './types'

describe('model pattern matching', () => {
    it('matches exact ids case-insensitively', () => {
        expect(matchesModelPattern('deepseek-chat', 'DeepSeek-Chat ')).toBe(true)
        expect(matchesModelPattern('deepseek-chat', 'deepseek-chat-v2')).toBe(false)
    })

    it('matches wildcards', () => {
        expect(matchesModelPattern('gpt-5*', 'gpt-5-mini')).toBe(true)
        expect(matchesModelPattern('gpt-5*', 'gpt-4o')).toBe(false)
        expect(matchesModelPattern('*', 'anything')).toBe(true)
    })

    it('escapes regex metacharacters in patterns', () => {
        expect(matchesModelPattern('gpt-4.1*', 'gpt-4x1')).toBe(false)
        expect(matchesModelPattern('gpt-4.1*', 'gpt-4.1-mini')).toBe(true)
    })

    it('prefers the most specific pattern', () => {
        const entries = [{ modelPattern: 'gpt-5*' }, { modelPattern: 'gpt-5.1*' }, { modelPattern: 'gpt-5.1-codex' }]
        expect(findBestMatch(entries, 'gpt-5.1-mini')?.modelPattern).toBe('gpt-5.1*')
        expect(findBestMatch(entries, 'gpt-5.1-codex')?.modelPattern).toBe('gpt-5.1-codex')
        expect(findBestMatch(entries, 'gpt-5-nano')?.modelPattern).toBe('gpt-5*')
    })
})

const entry = (modelPattern: string, max: number, protocol: ProviderProtocol = 'openai-chat'): ModelCapabilitiesV1 => ({
    schemaVersion: 1, modelPattern, protocol, reasoning: { kind: 'unsupported' }, temperature: { supported: false }, maxOutputTokens: { min: 1, max }, parameterStyle: 'none',
})
const snapshot = (fetchedAt: string, ...entries: ModelCapabilitiesV1[]): RemoteCatalogSnapshot => ({
    source: 'models.dev', fetchedAt, catalog: { schemaVersion: 1, catalogVersion: fetchedAt.slice(0, 10), publishedAt: fetchedAt, entries },
})
const maxOf = (modelId: string, catalogs: ModelCatalogs): number | undefined => resolveCapabilities({ protocol: 'openai-chat', modelId, catalogs }).capabilities.maxOutputTokens?.max

describe('resolveCapabilities', () => {
    it('falls back to the conservative unknown-model profile', () => {
        const resolved = resolveCapabilities({ protocol: 'openai-chat', modelId: 'my-private-model-7b', catalogs: {} })
        expect(resolved.isUnknownModel).toBe(true)
        expect(resolved.source).toEqual({ kind: 'unknown-model' })
        expect(resolved.capabilities.reasoning).toEqual({ kind: 'unsupported' })
        expect(resolved.capabilities.temperature).toEqual({ supported: false })
        expect(resolved.capabilities.maxOutputTokens).toBeUndefined()
        expect(resolved.capabilities.parameterStyle).toBe('none')
    })

    it('treats an empty model id as unknown, even with a profile attached', () => {
        const override: ModelCapabilityOverride = { reasoning: { kind: 'toggle', canDisable: true }, temperature: { supported: false }, parameterStyle: 'none' }
        const catalogs = { packaged: snapshot('2026-12-01T00:00:00Z', entry('*', 1)) }
        expect(resolveCapabilities({ protocol: 'openai-chat', modelId: '   ', catalogs }).isUnknownModel).toBe(true)
        expect(resolveCapabilities({ protocol: 'openai-chat', modelId: ' ', override, catalogs }).isUnknownModel).toBe(true)
    })

    it('asks the catalog fetched last first and the other one for the rest', () => {
        const older = [entry('both', 1), entry('old-only', 1)], newer = [entry('both', 2), entry('new-only', 2)]
        const refreshedLast = { packaged: snapshot('2026-12-01T10:00:00Z', ...older), refreshed: snapshot('2026-12-01T10:00:01Z', ...newer) }
        expect(['both', 'old-only', 'new-only'].map((id) => maxOf(id, refreshedLast))).toEqual([2, 1, 2])
        const packagedLast = { packaged: snapshot('2026-12-01T10:00:01Z', ...newer), refreshed: snapshot('2026-12-01T10:00:00.500Z', ...older) }
        expect(['both', 'old-only', 'new-only'].map((id) => maxOf(id, packagedLast))).toEqual([2, 1, 2])
        // The user's own download wins a tie.
        expect(maxOf('both', { packaged: snapshot('2026-12-01T10:00:00Z', entry('both', 1)), refreshed: snapshot('2026-12-01T10:00:00.000Z', entry('both', 2)) })).toBe(2)
    })

    it('works with either catalog alone and says where the profile came from', () => {
        const one = snapshot('2026-12-01T10:00:00Z', entry('model', 1))
        expect(resolveCapabilities({ protocol: 'openai-chat', modelId: 'model', catalogs: { packaged: one } }).source).toEqual({ kind: 'builtin', catalogVersion: '2026-12-01' })
        expect(resolveCapabilities({ protocol: 'openai-chat', modelId: 'model', catalogs: { refreshed: one } }).source).toEqual({ kind: 'remote', catalogVersion: '2026-12-01', fetchedAt: '2026-12-01T10:00:00Z' })
        // Entries never cross protocols.
        expect(resolveCapabilities({ protocol: 'anthropic-messages', modelId: 'model', catalogs: { packaged: one, refreshed: one } }).isUnknownModel).toBe(true)
    })

    it('finds a dated release or the latest alias under the plain name, and prefers an entry of its own', () => {
        const catalogs = { packaged: snapshot('2026-12-01T00:00:00Z', entry('model', 1), entry('model-2025-04-16', 2)), refreshed: snapshot('2026-12-02T00:00:00Z', entry('model', 3)) }
        for (const id of ['model-2026-01-31', 'model-20260131', 'Model-Latest']) expect(maxOf(id, catalogs), id).toBe(3)
        expect(maxOf('model-2025-04-16', catalogs)).toBe(2)
        for (const id of ['model-mini', 'model-2026', 'model-latest-mini', 'model-0131']) expect(maxOf(id, catalogs), id).toBeUndefined()
    })

    it('corrections beat both catalogs and hold without them', () => {
        const wrong = CORRECTIONS.map((item): ModelCapabilitiesV1 => ({ ...entry(item.modelPattern.replace('*', ''), 1, item.protocol) }))
        const catalogs = { packaged: snapshot('2026-12-01T00:00:00Z', ...wrong), refreshed: snapshot('2026-12-02T00:00:00Z', ...wrong) }
        for (const item of CORRECTIONS) {
            const input = { protocol: item.protocol, modelId: item.modelPattern.replace('*', '-20251101') }
            expect(modelCapabilitiesV1Schema.parse(item)).toEqual(item)
            expect(resolveCapabilities({ ...input, catalogs })).toEqual({ capabilities: item, source: { kind: 'builtin', catalogVersion: '2026-12-01' }, isUnknownModel: false })
            expect(resolveCapabilities({ ...input, catalogs: {} })).toEqual({ capabilities: item, source: { kind: 'builtin', catalogVersion: undefined }, isUnknownModel: false })
        }
    })

    it('the model\'s own profile replaces every other one as a whole', () => {
        const override: ModelCapabilityOverride = { reasoning: { kind: 'unsupported' }, temperature: { supported: true, min: 0, max: 1 }, parameterStyle: 'none' }
        const one = snapshot('2026-12-01T00:00:00Z', entry('model', 1))
        const resolved = resolveCapabilities({ protocol: 'openai-chat', modelId: 'model', override, catalogs: { packaged: one, refreshed: one } })
        expect(resolved).toEqual({ capabilities: { schemaVersion: 1, modelPattern: '*', protocol: 'openai-chat', ...override }, source: { kind: 'user-override' }, isUnknownModel: false })
        expect(resolved.capabilities.maxOutputTokens).toBeUndefined()
    })
})

describe('remote catalog schema', () => {
    const validEntry: ModelCapabilitiesV1 = {
        schemaVersion: 1,
        modelPattern: 'gpt-4o*',
        protocol: 'openai-chat',
        reasoning: { kind: 'unsupported' },
        temperature: { supported: true, min: 0, max: 2 },
        parameterStyle: 'none',
    }
    const validCatalog = { schemaVersion: 1, catalogVersion: '2026.09', publishedAt: '2026-09-01T00:00:00Z', entries: [validEntry] }

    it('accepts a valid catalog', () => {
        expect(parseRemoteCatalog(validCatalog).ok).toBe(true)
    })

    it('rejects unknown parameter styles', () => {
        const result = parseRemoteCatalog({ ...validCatalog, entries: [{ ...validEntry, parameterStyle: 'vendor.magic' }] })
        expect(result.ok).toBe(false)
    })

    it('rejects executable mapping code and unknown top-level fields', () => {
        const result = parseRemoteCatalog({ ...validCatalog, compile: 'return body' })
        expect(result.ok).toBe(false)
        const withFn = parseRemoteCatalog({ ...validCatalog, entries: [{ ...validEntry, reasoning: { kind: 'effort', values: ['x'], canDisable: false, map: '(v)=>v' } }] })
        expect(withFn.ok).toBe(false)
    })

    it('rejects inconsistent effort/parameter style combinations', () => {
        const result = parseRemoteCatalog({
            ...validCatalog,
            entries: [{ ...validEntry, reasoning: { kind: 'effort', values: ['low'], canDisable: false }, parameterStyle: 'none' }],
        })
        expect(result.ok).toBe(false)
    })

    it('rejects a budget profile whose minimum exceeds its maximum', () => {
        const result = parseRemoteCatalog({
            ...validCatalog,
            entries: [{ ...validEntry, reasoning: { kind: 'budget', minTokens: 10, maxTokens: 5, canDisable: true }, parameterStyle: 'qwen.enable-thinking' }],
        })
        expect(result.ok).toBe(false)
    })
})

describe('model capability override schema', () => {
    const reasonOf = (value: unknown): string | undefined => {
        const result = modelCapabilityOverrideSchema.safeParse(value)
        return result.success ? undefined : (result.error.issues[0] as { params?: { reason?: string } } | undefined)?.params?.reason
    }
    const valid: ModelCapabilityOverride = { reasoning: { kind: 'effort', values: ['low', 'high'], defaultValue: 'low', canDisable: false }, temperature: { supported: true, min: 0, max: 2 }, parameterStyle: 'openai.reasoning-effort' }

    it('accepts a profile without the catalog-only fields and rejects them when present', () => {
        expect(modelCapabilityOverrideSchema.safeParse(valid).success).toBe(true)
        expect(modelCapabilityOverrideSchema.safeParse(valid).data).not.toHaveProperty('schemaVersion')
    })

    it('reports stable sub-codes for inverted ranges and style/kind mismatches', () => {
        expect(reasonOf({ ...valid, reasoning: { kind: 'budget', minTokens: 10, maxTokens: 5, canDisable: true }, parameterStyle: 'qwen.enable-thinking' })).toBe('capability-range-inverted')
        expect(reasonOf({ ...valid, temperature: { supported: true, min: 1.5, max: 1 } })).toBe('capability-range-inverted')
        expect(reasonOf({ ...valid, maxOutputTokens: { min: 9, max: 8 } })).toBe('capability-range-inverted')
        expect(reasonOf({ ...valid, parameterStyle: 'none' })).toBe('capability-style-kind')
        // An empty ladder fails the array minimum before any refinement runs; the editor maps that issue to `capability-values-empty`.
        expect(modelCapabilityOverrideSchema.safeParse({ ...valid, reasoning: { kind: 'effort', values: [], canDisable: false } }).success).toBe(false)
    })

    it('rejects executable content and unknown styles', () => {
        expect(modelCapabilityOverrideSchema.safeParse({ ...valid, parameterStyle: 'vendor.magic' }).success).toBe(false)
        expect(modelCapabilityOverrideSchema.safeParse({ ...valid, reasoning: { ...valid.reasoning, map: '(v)=>v' } }).success).toBe(true) // stripped, not executed
        expect(modelCapabilityOverrideSchema.safeParse({ ...valid, reasoning: { ...valid.reasoning, map: '(v)=>v' } }).data?.reasoning).not.toHaveProperty('map')
    })
})
