import { contentSender } from '../test-utils/frames'
import 'fake-indexeddb/auto'
import { HISTORY_REVISION_KEY, type HistoryItemV1, type NewHistoryEntry } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { fakeStorageArea, memoryHistory, memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import { bumpHistoryRevision, createHistoryHandler, historySurfaceForSender } from './history-handler'
import { completion, createDatabaseConnection, HISTORY_STORE, promisify } from '../platform/chrome/storage/indexeddb-database'
import { createIndexedDbHistoryRepository } from '../platform/chrome/storage/indexeddb-history-repository'

const panel = { id: 'extension', url: 'chrome-extension://extension/sidepanel.html' }
const options = { id: 'extension', url: 'chrome-extension://extension/options.html' }
const content = contentSender('https://example.com/article', { id: 'extension', tab: { id: 1, windowId: 5 } })

const entry = (text: string): NewHistoryEntry => ({
    outputRenderingFormat: 'inherit' as const,
    text,
    result: 'r',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-Hans',
    actionId: 'translate',
    actionName: 'Translate',
    providerId: 'p1',
    providerName: 'P',
    modelId: 'm',
    surface: 'workbench',
})

describe('history surface', () => {
    it('is derived from the port sender, never from the message', () => {
        expect(historySurfaceForSender(panel, 'extension')).toBe('workbench')
        expect(historySurfaceForSender(content, 'extension')).toBe('quick')
        // The area overlay's card counts as a Quick surface.
        expect(historySurfaceForSender({ id: 'extension', url: 'chrome-extension://extension/region-capture.html#s1', tab: { id: 1, windowId: 5 } }, 'extension')).toBe('quick')
        expect(historySurfaceForSender(options, 'extension')).toBeUndefined()
        expect(historySurfaceForSender({ ...content, id: 'other' }, 'extension')).toBeUndefined()
        expect(historySurfaceForSender({ id: 'extension', url: 'https://example.com' }, 'extension')).toBeUndefined()
        expect(historySurfaceForSender({ ...content, url: 'file:///tmp/page.html' }, 'extension')).toBeUndefined()
        expect(historySurfaceForSender(undefined, 'extension')).toBeUndefined()
    })
})

describe('history requests', () => {
    function setup(maxItems = 1_000) {
        const repository = memoryHistory()
        const session = fakeStorageArea()
        const settings = memorySettings({ ...TEST_SETTINGS, history: { enabled: true, maxItems } })
        let revision = 0
        const handler = createHistoryHandler({ extensionId: 'extension', repository, settings, session, createRevision: () => `revision-${++revision}` })
        return { repository, session, handler }
    }

    const fileItem = (text: string, extra: Partial<HistoryItemV1> = {}): HistoryItemV1 => ({ favorite: false,
        schemaVersion: 1, id: `file-${text}`, dedupeKey: 'f'.repeat(64), createdAt: 500, updatedAt: 600, ...entry(text), ...extra,
    })

    it('returns real two-identity commits despite notification failure, rejects an ambiguous batch without notifying, and recovers', async () => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        const repository = createIndexedDbHistoryRepository({ connection, digest: (algorithm, data) => webcrypto.subtle.digest(algorithm, data) })
        const session = fakeStorageArea()
        const set = vi.spyOn(session, 'set').mockRejectedValue(new Error('Private notification failure'))
        const handler = createHistoryHandler({ extensionId: 'extension', repository, session, settings: memorySettings(TEST_SETTINGS) })
        const a = fileItem('passage', { id: 'a', actionId: 'a\0auto', sourceLanguage: 'en', favorite: true })
        const b = fileItem('zh-Hans\0passage', { id: 'b', actionId: 'a', sourceLanguage: 'auto', targetLanguage: 'en', favorite: false })
        const request = { version: 1, type: 'history.import', payload: { items: [a, b] } }
        expect(await handler(request, options)).toEqual({ version: 1, type: 'history.imported', payload: { added: 2, updated: 0, skipped: 0, overflow: 0, pruned: 0 } })
        expect(await repository.stats()).toEqual({ count: 2, favoriteCount: 1 })
        expect((await repository.list({ limit: 10 })).items.find((item) => item.id === a.id)?.dedupeKey).toBe('795e2f1f286c8a55d8080a581f4f32e1c1ca3c3187e54c7e3e174c76179d4879')
        expect((await repository.list({ limit: 10 })).items.find((item) => item.id === b.id)?.dedupeKey).toBe('da303bc40f8ea832a1349d03341d10b5fad238252ae32b0a1d52dc77673026bd')
        expect(await handler(request, options)).toMatchObject({ type: 'history.imported', payload: { skipped: 2 } })
        expect(set).toHaveBeenCalledOnce()
        const db = await connection.open()
        const transaction = db.transaction(HISTORY_STORE, 'readwrite')
        const done = completion(transaction)
        transaction.objectStore(HISTORY_STORE).put({ ...a, text: 'Different current identity occupying A', dedupeKey: '795e2f1f286c8a55d8080a581f4f32e1c1ca3c3187e54c7e3e174c76179d4879', favoriteKey: 1 })
        await done
        const before = await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).getAll())
        const failure = await handler({ version: 1, type: 'history.import', payload: { items: [fileItem('earlier'), { ...a, updatedAt: 900 }] } }, options)
        expect(failure).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'history-failed' } } })
        expect(JSON.stringify(failure)).not.toContain('occupied')
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).getAll())).toEqual(before)
        expect(set).toHaveBeenCalledOnce()
        expect(await handler({ version: 1, type: 'history.import', payload: { items: [fileItem('recovered')] } }, options)).toMatchObject({ type: 'history.imported', payload: { added: 1 } })
        expect(set).toHaveBeenCalledTimes(2)
    })

    it('ignores content scripts, other extensions and unknown messages', async () => {
        const { handler, repository } = setup()
        await repository.record(entry('secret'), { maxItems: 10 })
        expect(handler({ version: 1, type: 'history.list', payload: { limit: 10 } }, content)).toBeUndefined()
        expect(handler({ version: 1, type: 'history.clear' }, { ...panel, id: 'other' })).toBeUndefined()
        expect(handler({ version: 1, type: 'history.export' }, panel)).toBeUndefined()
        expect(handler({ version: 1, type: 'workbench.settings.get' }, panel)).toBeUndefined()
        expect(repository.items).toHaveLength(1)
    })

    it('lists, counts, deletes and clears for extension pages and signals changes through session storage', async () => {
        const { handler, repository, session } = setup()
        const first = await repository.record(entry('one'), { maxItems: 10 })
        await repository.record(entry('two'), { maxItems: 10 })
        expect(await handler({ version: 1, type: 'history.stats' }, options)).toEqual({ version: 1, type: 'history.stats', payload: { count: 2, favoriteCount: 0 } })
        const page = await handler({ version: 1, type: 'history.list', payload: { limit: 1 } }, panel)
        expect(page).toMatchObject({ type: 'history.page', payload: { items: [{ text: 'two' }], nextCursor: { id: expect.any(String) as string } } })
        expect(session.data[HISTORY_REVISION_KEY]).toBeUndefined()
        expect(await handler({ version: 1, type: 'history.delete', id: first.id }, panel)).toEqual({ version: 1, type: 'ok' })
        expect(repository.items.map((item) => item.text)).toEqual(['two'])
        expect(session.data[HISTORY_REVISION_KEY]).toBe('revision-1')
        expect(await handler({ version: 1, type: 'history.clear' }, options)).toEqual({ version: 1, type: 'ok' })
        expect(repository.items).toEqual([])
    })

    it('returns the repository error code with a safe message', async () => {
        const { handler, repository } = setup()
        repository.failWith = new TranslationError('STORAGE_FAILED', 'History could not be read.', { cause: new Error('C:\\private\\path') })
        const response = await handler({ version: 1, type: 'history.list', payload: { limit: 5 } }, panel)
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', retryable: true } } })
        expect(JSON.stringify(response)).not.toContain('private')
    })

    it('bumpHistoryRevision writes the session key', async () => {
        const session = fakeStorageArea()
        await bumpHistoryRevision(session, () => 'revision-test')
        expect(session.data[HISTORY_REVISION_KEY]).toBe('revision-test')
    })

    it('imports a batch for the Options page only, prunes to the stored limit and signals the change', async () => {
        const { handler, repository, session } = setup(100)
        const request = { version: 1, type: 'history.import', payload: { items: [fileItem('one'), fileItem('two')] } }
        // The Side Panel shares the history handler but gets no answer for an import; content scripts never do.
        expect(handler(request, panel)).toBeUndefined()
        expect(handler(request, content)).toBeUndefined()
        expect(repository.items).toHaveLength(0)
        expect(await handler(request, options)).toEqual({ version: 1, type: 'history.imported', payload: { added: 2, updated: 0, skipped: 0, overflow: 0, pruned: 0 } })
        expect(repository.items.map((item) => item.id).sort()).toEqual(['file-one', 'file-two'])
        expect(session.data[HISTORY_REVISION_KEY]).toBe('revision-1')
        expect(await handler(request, options)).toEqual({ version: 1, type: 'history.imported', payload: { added: 0, updated: 0, skipped: 2, overflow: 0, pruned: 0 } })
        // Malformed batches are not answered at all: empty, over the batch size, or an entry failing the item schema.
        expect(handler({ version: 1, type: 'history.import', payload: { items: [] } }, options)).toBeUndefined()
        expect(handler({ version: 1, type: 'history.import', payload: { items: [fileItem('bad', { text: '' })] } }, options)).toBeUndefined()
        expect(handler({ version: 1, type: 'history.import', payload: { items: Array.from({ length: 101 }, (_, index) => fileItem(`n${index}`)) } }, options)).toBeUndefined()
        expect(repository.items).toHaveLength(2)
    })

    it('prunes an imported batch to the history limit from the stored settings', async () => {
        const { handler, repository } = setup(100)
        const items = Array.from({ length: 100 }, (_, index) => fileItem(`t${index}`, { updatedAt: index }))
        await handler({ version: 1, type: 'history.import', payload: { items } }, options)
        expect(repository.items).toHaveLength(100)
        expect(await handler({ version: 1, type: 'history.import', payload: { items: [fileItem('newest', { updatedAt: 1_000 })] } }, options)).toMatchObject({ payload: { added: 1 } })
        expect(repository.items).toHaveLength(100)
        expect(repository.items.some((item) => item.text === 'newest')).toBe(true)
        expect(repository.items.some((item) => item.text === 't0')).toBe(false)
    })

    it('returns the repository error for a failed import batch', async () => {
        const { handler, repository } = setup()
        repository.failWith = new TranslationError('STORAGE_FAILED', 'History could not be imported.', { reason: 'history-failed', cause: new Error('C:\\private\\path') })
        const response = await handler({ version: 1, type: 'history.import', payload: { items: [fileItem('x')] } }, options)
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'history-failed' } } })
        expect(JSON.stringify(response)).not.toContain('private')
    })

    it('sets explicit stars only for trusted pages, does not revive deleted ids, and skips no-op notifications', async () => {
        const { handler, repository, session } = setup()
        const set = vi.spyOn(session, 'set')
        const item = await repository.record(entry('star me'), { maxItems: 100 })
        const request = { version: 1, type: 'history.favorite.set', id: item.id, favorite: true }
        expect(handler(request, content)).toBeUndefined()
        expect(handler(request, { ...options, id: 'other' })).toBeUndefined()
        expect(handler({ ...request, favorite: 'true' }, panel)).toBeUndefined()
        expect(await handler(request, panel)).toMatchObject({ type: 'history.favorite', payload: { item: { favorite: true, updatedAt: item.updatedAt } } })
        expect(set).toHaveBeenCalledOnce()
        expect(await handler(request, options)).toMatchObject({ type: 'history.favorite', payload: { item: { favorite: true } } })
        expect(set).toHaveBeenCalledOnce()
        expect(await handler({ version: 1, type: 'history.stats' }, panel)).toMatchObject({ payload: { count: 1, favoriteCount: 1 } })
        await handler({ version: 1, type: 'history.delete', id: item.id }, panel)
        expect(set).toHaveBeenCalledTimes(2)
        expect(await handler(request, panel)).toEqual({ version: 1, type: 'history.favorite', payload: {} })
        await handler({ version: 1, type: 'history.delete', id: item.id }, panel)
        await handler({ version: 1, type: 'history.clear' }, panel)
        expect(set).toHaveBeenCalledTimes(2)
    })
    it('uses different default revisions for commits at the same millisecond', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(42)
        try {
            const session = fakeStorageArea()
            const set = vi.spyOn(session, 'set')
            await bumpHistoryRevision(session)
            await bumpHistoryRevision(session)
            const first = set.mock.calls[0]![0][HISTORY_REVISION_KEY]
            const second = set.mock.calls[1]![0][HISTORY_REVISION_KEY]
            expect(typeof first).toBe('string')
            expect(first).not.toBe(second)
        } finally { clock.mockRestore() }
    })
    it('returns committed success when notifications fail and logs only a safe code', async () => {
        const repository = memoryHistory()
        const session = fakeStorageArea()
        const set = vi.spyOn(session, 'set').mockRejectedValue(new Error('private disk path and source text'))
        const log = vi.fn()
        const handler = createHistoryHandler({ extensionId: 'extension', repository, session, settings: memorySettings(TEST_SETTINGS), log })
        const item = await repository.record(entry('stored'), { maxItems: 100 })
        expect(await handler({ version: 1, type: 'history.favorite.set', id: item.id, favorite: true }, panel)).toMatchObject({ type: 'history.favorite', payload: { item: { favorite: true } } })
        expect(await handler({ version: 1, type: 'history.delete', id: item.id }, panel)).toEqual({ version: 1, type: 'ok' })
        expect(await handler({ version: 1, type: 'history.import', payload: { items: [fileItem('incoming')] } }, options)).toMatchObject({ type: 'history.imported', payload: { added: 1 } })
        expect(await handler({ version: 1, type: 'history.clear' }, options)).toEqual({ version: 1, type: 'ok' })
        expect(set).toHaveBeenCalledTimes(4)
        expect(log.mock.calls).toEqual(Array.from({ length: 4 }, () => [{ event: 'history.notify-failed' }]))
        expect(repository.items).toEqual([])
    })
    it('does not notify for failed writes or unchanged imports', async () => {
        const { handler, repository, session } = setup()
        const set = vi.spyOn(session, 'set')
        const request = { version: 1, type: 'history.import', payload: { items: [fileItem('same')] } }
        await handler(request, options)
        await handler(request, options)
        expect(set).toHaveBeenCalledOnce()
        repository.failWith = new TranslationError('STORAGE_FAILED', 'History could not be updated.', { reason: 'history-failed' })
        expect(await handler({ version: 1, type: 'history.favorite.set', id: 'file-same', favorite: true }, panel)).toMatchObject({ type: 'error', payload: { error: { reason: 'history-failed' } } })
        expect(set).toHaveBeenCalledOnce()
    })
})
