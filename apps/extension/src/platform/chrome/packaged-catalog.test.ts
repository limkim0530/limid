import { describe, expect, it, vi } from 'vitest'
import { TEST_PACKAGED_CATALOG } from '../../test-utils/fakes'
import { createPackagedCatalog } from './packaged-catalog'

const answer = (value: unknown = TEST_PACKAGED_CATALOG) => () => Promise.resolve(new Response(typeof value === 'string' ? value : JSON.stringify(value)))

describe('packaged model catalog', () => {
    it('is read from the package once, also by callers that arrive together', async () => {
        const read = vi.fn(answer())
        const load = createPackagedCatalog(read)
        expect(read).not.toHaveBeenCalled()
        expect(await Promise.all([load(), load()])).toEqual([TEST_PACKAGED_CATALOG, TEST_PACKAGED_CATALOG])
        expect(await load()).toEqual(TEST_PACKAGED_CATALOG)
        expect(read).toHaveBeenCalledOnce()
    })

    it.each([
        ['a failed read', () => Promise.reject(new TypeError('Failed to fetch'))],
        ['text that is not JSON', answer('<html>')],
        ['data of another shape', answer({ ...TEST_PACKAGED_CATALOG, catalog: { ...TEST_PACKAGED_CATALOG.catalog, entries: [{ modelPattern: 'x' }] } })],
    ])('reports %s and reads again on the next call', async (_name, broken) => {
        const read = vi.fn<() => Promise<Response>>(answer()).mockImplementationOnce(broken)
        const load = createPackagedCatalog(read)
        await expect(load()).rejects.toThrow()
        expect(await load()).toEqual(TEST_PACKAGED_CATALOG)
        expect(read).toHaveBeenCalledTimes(2)
    })
})
