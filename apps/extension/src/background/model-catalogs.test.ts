import { describe, expect, it, vi } from 'vitest'
import { TEST_CATALOG, TEST_PACKAGED_CATALOG } from '../test-utils/fakes'
import { createModelCatalogs } from './model-catalogs'

describe('model catalogs for the worker', () => {
    it('gives both catalogs, and re-reads the refreshed one each time', async () => {
        const refreshed = vi.fn<() => Promise<typeof TEST_CATALOG | undefined>>(() => Promise.resolve(undefined)).mockResolvedValueOnce(TEST_CATALOG)
        const unreadable = vi.fn()
        const load = createModelCatalogs(refreshed, () => Promise.resolve(TEST_PACKAGED_CATALOG), unreadable)
        expect(await load()).toEqual({ packaged: TEST_PACKAGED_CATALOG, refreshed: TEST_CATALOG })
        expect(await load()).toEqual({ packaged: TEST_PACKAGED_CATALOG, refreshed: undefined })
        expect(unreadable).not.toHaveBeenCalled()
    })

    it('reports an unreadable packaged catalog and goes on with the refreshed one', async () => {
        const error = new Error('unreadable'), unreadable = vi.fn()
        expect(await createModelCatalogs(() => Promise.resolve(TEST_CATALOG), () => Promise.reject(error), unreadable)()).toEqual({ packaged: undefined, refreshed: TEST_CATALOG })
        expect(unreadable).toHaveBeenCalledExactlyOnceWith(error)
    })
})
