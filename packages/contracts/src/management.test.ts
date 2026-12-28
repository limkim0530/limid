import { describe, expect, it } from 'vitest'
import { managementRequestSchema, managementResponseSchema } from './management'
import { CAPABILITY_CATALOG_STORAGE_KEY, remoteCatalogSnapshotSchema, type RemoteCatalogSnapshot } from './model-capabilities'
import { DEFAULT_SETTINGS } from './settings-schema'

const snapshot: RemoteCatalogSnapshot = {
    source: 'models.dev',
    fetchedAt: '2026-09-19T08:00:00.000Z',
    etag: '"abc"',
    catalog: {
        schemaVersion: 1,
        catalogVersion: '2026-09-19',
        publishedAt: '2026-09-19T08:00:00.000Z',
        entries: [{
            schemaVersion: 1,
            modelPattern: 'glm-5.3',
            protocol: 'openai-chat',
            reasoning: { kind: 'effort', values: ['low', 'high', 'max'], defaultValue: 'high', canDisable: false },
            temperature: { supported: true, min: 0, max: 2, defaultValue: 1 },
            maxOutputTokens: { min: 1, max: 131_072 },
            parameterStyle: 'openai.reasoning-effort',
        }],
    },
}

describe('management contracts', () => {
    it('requires complete current settings in save requests and successful responses', () => {
        const { history: _history, ...missingHistory } = DEFAULT_SETTINGS
        const { included: _included, ...missingIncluded } = DEFAULT_SETTINGS.sites
        expect(managementRequestSchema.safeParse({ version: 1, type: 'management.settings.save', payload: DEFAULT_SETTINGS }).success).toBe(true)
        for (const payload of [null, undefined, missingHistory, { ...DEFAULT_SETTINGS, sites: missingIncluded }]) {
            expect(managementRequestSchema.safeParse({ version: 1, type: 'management.settings.save', payload }).success).toBe(false)
            expect(managementResponseSchema.safeParse({ version: 1, type: 'management.settings', payload }).success).toBe(false)
        }
    })

    it('accepts the reset request without a payload', () => {
        expect(managementRequestSchema.parse({ version: 1, type: 'management.settings.reset' })).toEqual({ version: 1, type: 'management.settings.reset' })
        expect(managementRequestSchema.safeParse({ version: 2, type: 'management.settings.reset' }).success).toBe(false)
        expect(managementRequestSchema.safeParse({ version: 1, type: 'management.settings.remove' }).success).toBe(false)
    })

    it('answers a reset with the ordinary settings response', () => {
        const response = managementResponseSchema.parse({ version: 1, type: 'management.settings', payload: DEFAULT_SETTINGS })
        expect(response.type).toBe('management.settings')
        expect(managementResponseSchema.safeParse({ version: 1, type: 'management.reset' }).success).toBe(false)
    })

    it('carries the remote catalog snapshot in save requests and catalog responses', () => {
        expect(CAPABILITY_CATALOG_STORAGE_KEY).toBe('capabilityCatalog')
        expect(managementRequestSchema.safeParse({ version: 1, type: 'management.catalog.get' }).success).toBe(true)
        expect(managementRequestSchema.safeParse({ version: 1, type: 'management.catalog.clear' }).success).toBe(true)
        expect(managementRequestSchema.safeParse({ version: 1, type: 'management.catalog.save', payload: snapshot }).success).toBe(true)
        expect(managementRequestSchema.safeParse({ version: 1, type: 'management.catalog.save' }).success).toBe(false)
        expect(managementResponseSchema.safeParse({ version: 1, type: 'management.catalog', payload: snapshot }).success).toBe(true)
        expect(managementResponseSchema.safeParse({ version: 1, type: 'management.catalog' }).success).toBe(true)
    })

    it('rejects snapshots from other sources, with extra fields or with a foreign parameter style', () => {
        expect(remoteCatalogSnapshotSchema.safeParse({ ...snapshot, source: 'vendor' }).success).toBe(false)
        expect(remoteCatalogSnapshotSchema.safeParse({ ...snapshot, compile: 'return body' }).success).toBe(false)
        expect(remoteCatalogSnapshotSchema.safeParse({ ...snapshot, fetchedAt: 'yesterday' }).success).toBe(false)
        const entry = snapshot.catalog.entries[0]!
        expect(remoteCatalogSnapshotSchema.safeParse({ ...snapshot, catalog: { ...snapshot.catalog, entries: [{ ...entry, parameterStyle: 'anthropic.adaptive-effort' }] } }).success).toBe(false)
        expect(remoteCatalogSnapshotSchema.safeParse({ ...snapshot, catalog: { ...snapshot.catalog, entries: [{ ...entry, parameterStyle: 'deepseek.thinking-effort' }] } }).success).toBe(true)
        expect(remoteCatalogSnapshotSchema.safeParse({ ...snapshot, catalog: { ...snapshot.catalog, entries: [{ ...entry, reasoning: { kind: 'toggle', canDisable: true }, parameterStyle: 'compat.thinking-type' }] } }).success).toBe(true)
        expect(remoteCatalogSnapshotSchema.safeParse({ ...snapshot, catalog: { ...snapshot.catalog, entries: [{ ...entry, parameterStyle: 'compat.thinking-type' }] } }).success).toBe(false)
    })
})
