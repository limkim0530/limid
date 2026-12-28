import type { ModelCapabilitiesV1, RemoteCatalogSnapshot } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { CORRECTIONS } from '../corrections'
import { formatCatalog, mergeCatalog } from './merge-catalog'

const entry = (modelPattern: string, max = 1_000, protocol: ModelCapabilitiesV1['protocol'] = 'openai-chat'): ModelCapabilitiesV1 => ({
    schemaVersion: 1, modelPattern, protocol, reasoning: { kind: 'unsupported' }, temperature: { supported: false }, maxOutputTokens: { min: 1, max }, parameterStyle: 'none',
})
const snapshot = (day: string, ...entries: ModelCapabilitiesV1[]): RemoteCatalogSnapshot => ({
    source: 'models.dev', fetchedAt: `${day}T08:00:00.000Z`, etag: `"${day}"`,
    catalog: { schemaVersion: 1, catalogVersion: day, publishedAt: `${day}T08:00:00.000Z`, entries },
})
const ids = (catalog: RemoteCatalogSnapshot): string[] => catalog.catalog.entries.map((item) => `${item.modelPattern}:${item.maxOutputTokens?.max}`)

describe('mergeCatalog', () => {
    it('adds and updates models, keeps the ones models.dev dropped and reports each', () => {
        const old = mergeCatalog(undefined, snapshot('2026-10-01', entry('retired'), entry('changed', 1), entry('same'))).catalog
        const { catalog, report } = mergeCatalog(old, snapshot('2026-12-01', entry('same'), entry('changed', 2), entry('added')))
        expect(ids(catalog)).toEqual(['added:1000', 'changed:2', 'retired:1000', 'same:1000'])
        expect(report).toMatchObject({ added: ['openai-chat added'], updated: ['openai-chat changed'], kept: ['openai-chat retired'] })
        expect(catalog).toMatchObject({ fetchedAt: '2026-12-01T08:00:00.000Z', catalog: { catalogVersion: '2026-12-01' } })
        // The ETag belongs to a download of the user's own.
        expect(catalog).not.toHaveProperty('etag')
    })

    it('tells the protocols of one model apart and does not mind the case of its name', () => {
        const old = mergeCatalog(undefined, snapshot('2026-10-01', entry('Model'), entry('model', 1, 'openai-responses'))).catalog
        const { catalog, report } = mergeCatalog(old, snapshot('2026-12-01', entry('model', 2)))
        expect(ids(catalog)).toEqual(['model:2', 'model:1'])
        expect(report).toMatchObject({ added: [], updated: ['openai-chat model'], kept: ['openai-responses model'] })
    })

    it('returns the old catalog itself when nothing changed, whatever the order and the download time', () => {
        const old = mergeCatalog(undefined, snapshot('2026-10-01', entry('a'), entry('b'))).catalog
        const { schemaVersion, ...rest } = entry('a')
        expect(mergeCatalog(old, snapshot('2026-12-01', entry('b'), { ...rest, schemaVersion })).catalog).toBe(old)
        // A model that only disappeared upstream is no change either.
        expect(mergeCatalog(old, snapshot('2026-12-01', entry('a'))).catalog).toBe(old)
    })

    it('refuses data older than the catalog', () => {
        const old = mergeCatalog(undefined, snapshot('2026-12-01', entry('a'))).catalog
        expect(() => mergeCatalog(old, snapshot('2026-10-01', entry('a', 2)))).toThrow('older than the packaged catalog')
    })

    it('says when models.dev has caught up with a correction', () => {
        const [mythos, second] = CORRECTIONS
        if (!mythos || !second) throw new Error('expected corrections')
        const { report } = mergeCatalog(undefined, snapshot('2026-12-01', { ...mythos }, { ...second, temperature: { supported: true, min: 0, max: 1 } }))
        expect(report.corrections.map(({ upstream }) => upstream)).toEqual(['same', 'different', 'missing', 'missing'])
    })

    it('writes one model per line and reads back the same', () => {
        const { catalog } = mergeCatalog(undefined, snapshot('2026-12-01', entry('b'), entry('a')))
        const text = formatCatalog(catalog)
        expect(text.split('\n').slice(1, 3).map((line) => line.slice(0, 20))).toEqual(['{"modelPattern":"a",', '{"modelPattern":"b",'])
        expect(JSON.parse(text)).toEqual(catalog)
    })
})
