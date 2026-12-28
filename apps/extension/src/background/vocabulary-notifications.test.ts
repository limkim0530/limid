import { fakeFrameContext } from '../test-utils/frames'
import 'fake-indexeddb/auto'
import { VOCABULARY_REVISION_KEY, type VocabularyItemV1, type VocabularyRequest } from '@limid/contracts'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createDatabaseConnection, promisify, VOCABULARY_STORE } from '../platform/chrome/storage/indexeddb-database'
import { createIndexedDbVocabularyRepository } from '../platform/chrome/storage/indexeddb-vocabulary-repository'
import { fakeStorageArea, memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import { bumpVocabularyRevision, createVocabularyHandler, notifyVocabularyChanged } from './vocabulary-handler'

const sender = { id: 'extension', url: 'chrome-extension://extension/options.html' }
const panel = { ...sender, url: 'chrome-extension://extension/sidepanel.html' }
const entry = (term: string) => ({ term, description: term + ' explained', sourceLanguage: 'en' as const, targetLanguage: 'zh-Hans' as const })
const file = (term: string): VocabularyItemV1 => ({ schemaVersion: 1, id: 'file-' + term, dedupeKey: 'f'.repeat(64), ...entry(term), createdAt: 10, updatedAt: 20, reviewCount: 4 })
function setup(maxItems = 10000) {
    const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
    const repository = createIndexedDbVocabularyRepository({ connection, maxItems, createId: () => 'created', now: () => 100,
        digest: (algorithm, data) => webcrypto.subtle.digest(algorithm, data) })
    const physical = async () => { const db = await connection.open(); return promisify(db.transaction(VOCABULARY_STORE).objectStore(VOCABULARY_STORE).getAll()) as Promise<VocabularyItemV1[]> }
    return { repository, physical }
}

describe('committed vocabulary results and independent notifications', () => {
    it.each(['collect', 'refresh', 'forget', 'clear', 'import', 'review'] as const)('%s remains successful with each notification failure and keeps full physical truth', async (operation) => {
        for (const fault of ['session', 'quick', 'both', 'token']) {
            const test = setup()
            await test.repository.importMany([file('alpha')])
            const before = await test.physical()
            const session = fakeStorageArea()
            const set = session.set.bind(session)
            const sessionSet = vi.fn<(values: Record<string, unknown>) => Promise<void>>((values) => fault === 'session' || fault === 'both' ? Promise.reject(new Error('private-secret')) : set(values))
            session.set = sessionSet
            const quick = vi.fn(async () => { if (fault === 'quick' || fault === 'both') throw new Error('private-secret') })
            const createRevision = vi.fn(() => { if (fault === 'token') throw new Error('private-secret'); return 'revision-unique' })
            const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository: test.repository, settings: memorySettings(TEST_SETTINGS), session, onChanged: quick, createRevision })
            let request: VocabularyRequest
            if (operation === 'collect' || operation === 'refresh') request = { version: 1, type: 'vocabulary.collect', payload: entry(operation === 'collect' ? 'gamma' : 'alpha') }
            else if (operation === 'forget' || operation === 'review') request = { version: 1, type: operation === 'forget' ? 'vocabulary.forget' : 'vocabulary.review', id: before[0]!.id }
            else if (operation === 'import') request = { version: 1, type: 'vocabulary.import', payload: { items: [file('beta')] } }
            else request = { version: 1, type: 'vocabulary.clear' }
            const response = await handler(request, operation === 'review' ? panel : sender)
            expect(response?.type).toBe(operation === 'collect' || operation === 'refresh' ? 'vocabulary.item' : operation === 'import' ? 'vocabulary.imported' : operation === 'review' ? 'vocabulary.reviewed' : 'ok')
            expect(JSON.stringify(response)).not.toContain('private-secret')
            expect(quick).toHaveBeenCalledOnce()
            expect(createRevision).toHaveBeenCalledOnce()
            expect(sessionSet).toHaveBeenCalledTimes(fault === 'token' ? 0 : 1)
            const after = await test.physical()
            if (operation === 'forget' || operation === 'clear') expect(after).toEqual([])
            else if (operation === 'review') expect(after).toEqual([{ ...before[0], updatedAt: 100, reviewCount: 5 }])
            else if (operation === 'refresh') {
                expect(response).toMatchObject({ payload: { created: false, item: { id: 'file-alpha' } } })
                expect(after).toEqual([{ ...before[0], updatedAt: 100 }])
            } else if (operation === 'collect') {
                expect(response).toMatchObject({ payload: { created: true, item: { id: 'created', term: 'gamma', createdAt: 100, updatedAt: 100, reviewCount: 0 } } })
                expect(after.find((item) => item.id === before[0]!.id)).toEqual(before[0])
                expect(after).toHaveLength(2)
            } else {
                expect(response).toEqual({ version: 1, type: 'vocabulary.imported', payload: { added: 1, updated: 0, skipped: 0, overflow: 0 } })
                expect(after.find((item) => item.id === before[0]!.id)).toEqual(before[0])
                expect(after.find((item) => item.id === 'file-beta')).toMatchObject({ ...file('beta'), dedupeKey: expect.stringMatching(/^[a-f0-9]{64}$/) as string })
            }
        }
    })
    it('does not notify missing deletion/review, empty clear, skipped/overflow-only imports or reads, and preserves all fields', async () => {
        const test = setup(1)
        const session = fakeStorageArea()
        const set = vi.spyOn(session, 'set')
        const quick = vi.fn()
        const createRevision = vi.fn(() => 'new')
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository: test.repository, settings: memorySettings(TEST_SETTINGS), session, onChanged: quick, createRevision })
        expect(await handler({ version: 1, type: 'vocabulary.clear' }, sender)).toEqual({ version: 1, type: 'ok' })
        await test.repository.importMany([file('alpha')])
        const before = await test.physical()
        const requests: VocabularyRequest[] = [
            { version: 1, type: 'vocabulary.forget', id: 'missing' }, { version: 1, type: 'vocabulary.review', id: 'missing' },
            { version: 1, type: 'vocabulary.import', payload: { items: [file('alpha')] } },
            { version: 1, type: 'vocabulary.import', payload: { items: [file('beta')] } },
            { version: 1, type: 'vocabulary.list', payload: { limit: 30 } }, { version: 1, type: 'vocabulary.stats' },
            { version: 1, type: 'vocabulary.lookup', payload: { term: 'alpha', sourceLanguage: 'en' } }, { version: 1, type: 'vocabulary.sample' },
        ]
        for (const request of requests) expect((await handler(request, request.type === 'vocabulary.review' || request.type === 'vocabulary.sample' ? panel : sender))?.type).not.toBe('error')
        expect(await test.physical()).toEqual(before)
        expect(await test.repository.touch('missing', 'en')).toBeUndefined()
        expect(set).not.toHaveBeenCalled()
        expect(quick).not.toHaveBeenCalled()
        expect(createRevision).not.toHaveBeenCalled()
    })
    it('uses fresh strings even when wall time is fixed or moves backwards, without reading the legacy revision', async () => {
        const session = fakeStorageArea({ [VOCABULARY_REVISION_KEY]: 42 })
        const set = vi.spyOn(session, 'set')
        const get = vi.spyOn(session, 'get')
        const clock = vi.spyOn(Date, 'now').mockReturnValue(42)
        try {
            await bumpVocabularyRevision(session)
            clock.mockReturnValue(0)
            await bumpVocabularyRevision(session)
            const values = set.mock.calls.map(([value]) => value[VOCABULARY_REVISION_KEY])
            expect(values.every((value) => typeof value === 'string')).toBe(true)
            expect(new Set(values).size).toBe(2)
            expect(get).not.toHaveBeenCalled()
        } finally { clock.mockRestore() }
    })
    it('still notifies a committed collect refresh even when fixed wall time leaves every field equal', async () => {
        const test = setup()
        await test.repository.collect(entry('alpha'))
        const before = await test.physical()
        const session = fakeStorageArea()
        const quick = vi.fn()
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository: test.repository, settings: memorySettings(TEST_SETTINGS), session, onChanged: quick })
        const response = await handler({ version: 1, type: 'vocabulary.collect', payload: entry('alpha') }, sender)
        expect(response).toEqual({ version: 1, type: 'vocabulary.item', payload: { created: false, item: before[0] } })
        expect(await test.physical()).toEqual(before)
        expect(quick).toHaveBeenCalledOnce()
        expect(typeof session.data[VOCABULARY_REVISION_KEY]).toBe('string')
    })
    it('awaits the independent Quick promise before reporting internal notification failure', async () => {
        const session = { set: vi.fn(() => Promise.reject(new Error('private'))) }
        let finish!: () => void
        const quick = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
        let ended = false
        const result = notifyVocabularyChanged(session, quick, () => 'new').catch((error: unknown) => { ended = true; return error })
        await Promise.resolve()
        await Promise.resolve()
        expect(quick).toHaveBeenCalledOnce()
        expect(ended).toBe(false)
        finish()
        expect(await result).toMatchObject({ message: 'Vocabulary change notification failed' })
    })
})
