import { CAPABILITY_CATALOG_STORAGE_KEY, type RemoteCatalogSnapshot } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { fakeStorageArea, TEST_CATALOG } from '../../../test-utils/fakes'
import { createChromeCatalogRepository } from './chrome-catalog-repository'

describe('createChromeCatalogRepository', () => {
    it('reads nothing as undefined, round-trips a snapshot and clears only its own key', async () => {
        const area = fakeStorageArea({ settings: { untouched: true } })
        const repo = createChromeCatalogRepository(area)
        expect(await repo.load()).toBeUndefined()
        await repo.save(TEST_CATALOG)
        expect(area.data[CAPABILITY_CATALOG_STORAGE_KEY]).toEqual(TEST_CATALOG)
        expect(await repo.load()).toEqual(TEST_CATALOG)
        await repo.clear()
        expect(area.data).toEqual({ settings: { untouched: true } })
        expect(await repo.load()).toBeUndefined()
    })

    it('treats a corrupt value as absent, reports it and never throws', async () => {
        const issues: string[][] = []
        const area = fakeStorageArea({ [CAPABILITY_CATALOG_STORAGE_KEY]: { source: 'models.dev', catalog: { schemaVersion: 1, entries: 'nope' } } })
        const repo = createChromeCatalogRepository(area, { onInvalid: (i) => issues.push(i) })
        expect(await repo.load()).toBeUndefined()
        expect(issues).toHaveLength(1)
        expect(issues[0]?.length).toBeGreaterThan(0)
        // The corrupt value is left in place until the next save or clear.
        expect(area.data[CAPABILITY_CATALOG_STORAGE_KEY]).toBeDefined()
    })

    it('refuses to persist an invalid snapshot', async () => {
        const area = fakeStorageArea()
        const repo = createChromeCatalogRepository(area)
        await expect(repo.save({ ...TEST_CATALOG, source: 'vendor' } as unknown as RemoteCatalogSnapshot)).rejects.toThrow()
        const foreign = structuredClone(TEST_CATALOG)
        foreign.catalog.entries[0]!.parameterStyle = 'anthropic.adaptive-effort'
        await expect(repo.save(foreign)).rejects.toThrow()
        expect(area.data).toEqual({})
    })
})
