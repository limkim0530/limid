import { DEFAULT_SETTINGS, type RemoteCatalogSnapshot } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { TEST_CATALOG } from '../../../test-utils/fakes'
import { createCatalogClient, type CatalogClient } from './catalog-client'
import { RequestError } from './request-error'

const operations = ['load', 'save', 'clear'] as const
const call = (client: CatalogClient, operation: typeof operations[number]) => operation === 'save' ? client.save(TEST_CATALOG) : client[operation]()
const entry = TEST_CATALOG.catalog.entries[0]!
const withEntries = (entries: unknown[]) => ({ ...TEST_CATALOG, catalog: { ...TEST_CATALOG.catalog, entries } })

describe('catalog runtime client contract', () => {
    it('sends the three exact version-one messages and returns validated snapshots or an absent cache', async () => {
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'management.catalog', payload: TEST_CATALOG, ignored: 'envelope field' })
            .mockResolvedValueOnce({ version: 1, type: 'management.catalog', payload: { ...TEST_CATALOG, etag: '"saved"' } })
            .mockResolvedValueOnce({ version: 1, type: 'management.catalog' })
        const client = createCatalogClient(send)
        const loaded = await client.load()
        expect(loaded).toEqual(TEST_CATALOG)
        expect(loaded).not.toBe(TEST_CATALOG)
        expect(await client.save(TEST_CATALOG)).toEqual({ ...TEST_CATALOG, etag: '"saved"' })
        expect(await client.clear()).toBeUndefined()
        expect(send.mock.calls).toEqual([
            [{ version: 1, type: 'management.catalog.get' }],
            [{ version: 1, type: 'management.catalog.save', payload: TEST_CATALOG }],
            [{ version: 1, type: 'management.catalog.clear' }],
        ])
    })

    it.each(operations)('%s accepts both a complete reply and no payload without guessing the outcome', async operation => {
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'management.catalog', payload: TEST_CATALOG })
            .mockResolvedValueOnce({ version: 1, type: 'management.catalog' })
        const client = createCatalogClient(send)
        expect(await call(client, operation)).toEqual(TEST_CATALOG)
        expect(await call(client, operation)).toBeUndefined()
        expect(send).toHaveBeenCalledTimes(2)
    })

    it.each(operations)('%s rejects invalid envelopes, strict snapshots, capabilities and errors with one send each', async operation => {
        const badPayloads: unknown[] = [
            null, {}, { ...TEST_CATALOG, source: 'other' }, { ...TEST_CATALOG, fetchedAt: 'yesterday' },
            { ...TEST_CATALOG, etag: 'e'.repeat(257) }, { ...TEST_CATALOG, extra: true },
            { ...TEST_CATALOG, catalog: { ...TEST_CATALOG.catalog, schemaVersion: 2 } },
            withEntries([{ ...entry, reasoning: { kind: 'budget', min: -1, max: 10 } }]),
            withEntries([{ ...entry, parameterStyle: 'anthropic.adaptive-effort' }]),
            withEntries(Array.from({ length: 2001 }, () => entry)),
        ]
        const responses = [
            undefined, null, {}, { version: 2, type: 'management.catalog', payload: TEST_CATALOG },
            ...badPayloads.map(payload => ({ version: 1, type: 'management.catalog', payload })),
            { version: 1, type: 'error' }, { version: 1, type: 'error', payload: { error: { code: 'INVALID', message: 'bad', retryable: true } } },
            { version: 1, type: 'error', payload: { error: { code: 'UNKNOWN', message: 'bad' } } },
            { version: 1, type: 'management.settings', payload: DEFAULT_SETTINGS }, { version: 1, type: 'management.conflict' },
        ]
        for (const response of responses) {
            const send = vi.fn().mockResolvedValue(response)
            await expect(call(createCatalogClient(send), operation)).rejects.toMatchObject({ error: { code: 'UNKNOWN', reason: 'invalid-response' } })
            expect(send).toHaveBeenCalledTimes(1)
        }
    })

    it('projects unknown fields from a legal capability entry using the current non-strict shape', async () => {
        const send = vi.fn().mockResolvedValue({ version: 1, type: 'management.catalog', payload: withEntries([{ ...entry, extra: 'discard' }]) })
        expect((await createCatalogClient(send).load())?.catalog.entries).toEqual([entry])
        expect(send).toHaveBeenCalledTimes(1)
    })

    it.each(operations)('%s accepts current capacity limits including an empty stored catalog', async operation => {
        const boundary: RemoteCatalogSnapshot = { ...TEST_CATALOG, etag: 'e'.repeat(256), catalog: { ...TEST_CATALOG.catalog, entries: Array.from({ length: 2000 }, () => entry) } }
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'management.catalog', payload: boundary })
            .mockResolvedValueOnce({ version: 1, type: 'management.catalog', payload: { ...TEST_CATALOG, catalog: { ...TEST_CATALOG.catalog, entries: [] } } })
        const client = createCatalogClient(send)
        expect(await call(client, operation)).toEqual(boundary)
        expect((await call(client, operation))?.catalog.entries).toEqual([])
        expect(send).toHaveBeenCalledTimes(2)
    })

    it.each(operations)('%s preserves PublicError and the original transport rejection without retry', async operation => {
        const error = { code: 'CONFIG_INVALID', message: 'Stored catalog is invalid.', reason: 'catalog-invalid', retryable: false } as const
        const transport = new Error('Send failed')
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'error', payload: { error } }).mockRejectedValueOnce(transport)
        const client = createCatalogClient(send)
        const failed = call(client, operation)
        await expect(failed).rejects.toBeInstanceOf(RequestError)
        await expect(failed).rejects.toMatchObject({ error })
        await expect(call(client, operation)).rejects.toBe(transport)
        expect(send).toHaveBeenCalledTimes(2)
    })
})
