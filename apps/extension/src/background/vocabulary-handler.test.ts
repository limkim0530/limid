import { contentSender, fakeFrameContext } from '../test-utils/frames'
import { VOCABULARY_REVISION_KEY, type VocabularyItemV1 } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { describe, expect, it, vi } from 'vitest'
import { fakeStorageArea, memorySettings, memoryVocabulary, TEST_SETTINGS } from '../test-utils/fakes'
import { bumpVocabularyRevision, createVocabularyHandler, vocabularySenderKind } from './vocabulary-handler'

const panel = { id: 'extension', url: 'chrome-extension://extension/sidepanel.html' }
const options = { id: 'extension', url: 'chrome-extension://extension/options.html' }
const content = contentSender('https://example.com/article', { id: 'extension', tab: { id: 1, windowId: 5 } })

const collect = (term: string, description = `${term} explained`) => ({ version: 1, type: 'vocabulary.collect', payload: { term, description, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } })

describe('vocabulary sender kind', () => {
    it('is derived from the sender, never from the message', () => {
        expect(vocabularySenderKind(panel, 'extension')).toBe('page')
        expect(vocabularySenderKind(options, 'extension')).toBe('page')
        expect(vocabularySenderKind(content, 'extension')).toBe('content')
        expect(vocabularySenderKind({ ...content, id: 'other' }, 'extension')).toBeUndefined()
        expect(vocabularySenderKind({ ...panel, id: 'other' }, 'extension')).toBeUndefined()
        expect(vocabularySenderKind({ id: 'extension', url: 'https://example.com' }, 'extension')).toBeUndefined()
        expect(vocabularySenderKind({ ...content, url: 'file:///tmp/page.html' }, 'extension')).toBeUndefined()
        expect(vocabularySenderKind({ id: 'extension', url: 'chrome-extension://extension/quick-ui.html' }, 'extension')).toBeUndefined()
    })
})

describe('vocabulary requests', () => {
    it('serves writing words only to the real Side Panel, with no mutation or notification', async () => {
        const repository = memoryVocabulary()
        await repository.collect({ term: 'hello', description: 'private explanation', sourceLanguage: 'en', targetLanguage: 'ja' })
        const read = vi.spyOn(repository, 'generationWords')
        const before = structuredClone(repository.items)
        const session = fakeStorageArea(), changed = vi.fn()
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session, onChanged: changed })
        const request = { version: 1, type: 'vocabulary.generation.words' }
        for (const sender of [options, content, { ...panel, id: 'other' }, { ...panel, url: 'chrome-extension://other/sidepanel.html' }, { ...panel, url: 'https://example.com/sidepanel.html' }, { id: 'extension' }]) expect(handler(request, sender)).toBeUndefined()
        expect(handler({ ...request, payload: { surface: 'sidepanel' } }, panel)).toBeUndefined()
        expect(read).not.toHaveBeenCalled()
        expect(await handler(request, panel)).toEqual({ version: 1, type: 'vocabulary.generation.words', payload: { items: [{ id: repository.items[0]!.id, term: 'hello', sourceLanguage: 'en', reviewCount: 0 }] } })
        expect(read).toHaveBeenCalledTimes(1)
        expect(repository.items).toEqual(before)
        expect(session.data).toEqual({})
        expect(changed).not.toHaveBeenCalled()
        repository.failWith = new TranslationError('STORAGE_FAILED', 'Could not read writing words.', { cause: new Error('private disk path'), reason: 'vocabulary-failed' })
        expect(await handler(request, panel)).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'vocabulary-failed' } } })
    })
    it('restricts review operations to the Side Panel and leaves read-only sampling unannounced', async () => {
        const repository = memoryVocabulary()
        const session = fakeStorageArea()
        let changes = 0
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session, onChanged: () => { changes += 1 } })
        const { item } = await repository.collect({ term: 'hello', description: '你好', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        for (const request of [{ version: 1, type: 'vocabulary.sample' }, { version: 1, type: 'vocabulary.review', id: item.id }]) {
            for (const sender of [options, content, { ...panel, id: 'other' }]) expect(handler(request, sender)).toBeUndefined()
        }
        expect(await handler({ version: 1, type: 'vocabulary.sample' }, panel)).toEqual({ version: 1, type: 'vocabulary.page', payload: { items: [item], truncated: false } })
        expect(changes).toBe(0)
        expect(session.data).toEqual({})
        expect(await handler({ version: 1, type: 'vocabulary.review', id: item.id }, panel)).toMatchObject({ type: 'vocabulary.reviewed', payload: { item: { id: item.id, reviewCount: 1 } } })
        expect(changes).toBe(1)
        expect(session.data[VOCABULARY_REVISION_KEY]).toBeDefined()
        expect(await handler({ version: 1, type: 'vocabulary.review', id: 'deleted' }, panel)).toEqual({ version: 1, type: 'vocabulary.reviewed', payload: {} })
        expect(changes).toBe(1)
        expect(handler({ version: 1, type: 'vocabulary.review', id: '' }, panel)).toBeUndefined()
    })

    it('reports storage failures safely but preserves success when only the change notification fails', async () => {
        const repository = memoryVocabulary()
        const session = { ...fakeStorageArea(), set: () => Promise.reject(new Error('notification failed')) }
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session })
        const { item } = await repository.collect({ term: 'hello', description: '你好', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        expect(await handler({ version: 1, type: 'vocabulary.review', id: item.id }, panel)).toMatchObject({ type: 'vocabulary.reviewed', payload: { item: { reviewCount: 1 } } })
        repository.failWith = new TranslationError('STORAGE_FAILED', 'The vocabulary could not be updated.', { cause: new Error('private disk path'), reason: 'vocabulary-failed' })
        for (const request of [{ version: 1, type: 'vocabulary.sample' }, { version: 1, type: 'vocabulary.review', id: item.id }]) {
            const response = await handler(request, panel)
            expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'vocabulary-failed' } } })
            expect(JSON.stringify(response)).not.toContain('private')
        }
        expect(repository.items[0]?.reviewCount).toBe(1)
    })

    function setup() {
        const repository = memoryVocabulary()
        const session = fakeStorageArea()
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session, createRevision: () => 'revision-42' })
        return { repository, session, handler }
    }

    it('settles an automatic language once for collect, lookup and import, and keeps explicit languages apart', async () => {
        const repository = memoryVocabulary()
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session: fakeStorageArea() })
        const gift = (sourceLanguage: string) => ({ version: 1, type: 'vocabulary.collect', payload: { term: 'Gift', description: sourceLanguage, sourceLanguage, targetLanguage: 'zh-Hans' } })
        const lookup = async (sourceLanguage: string, term = 'gift') => handler({ version: 1, type: 'vocabulary.lookup', payload: { term, sourceLanguage } }, content)
        expect(await handler(gift('auto'), content)).toMatchObject({ payload: { created: true, item: { sourceLanguage: 'en' } } })
        expect(await handler(gift('en'), content)).toMatchObject({ payload: { created: false, item: { sourceLanguage: 'en' } } })
        expect(await lookup('de')).toMatchObject({ payload: {} })
        expect(await handler(gift('de'), content)).toMatchObject({ payload: { created: true, item: { sourceLanguage: 'de' } } })
        expect(await lookup('auto')).toMatchObject({ payload: { item: { description: 'en' } } })
        expect(await lookup('de')).toMatchObject({ payload: { item: { description: 'de' } } })
        // Text the pair rule cannot place stays undetermined instead of joining a known language.
        await handler({ version: 1, type: 'vocabulary.collect', payload: { term: 'привет', description: 'hi', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } }, content)
        expect(await lookup('auto', 'привет')).toMatchObject({ payload: { item: { sourceLanguage: 'auto' } } })
        const file = { ...repository.items[0]!, id: 'file', term: '设备', sourceLanguage: 'auto' }
        await handler({ version: 1, type: 'vocabulary.import', payload: { items: [file] } }, options)
        expect(await lookup('zh-Hans', '设备')).toMatchObject({ payload: { item: { id: 'file', sourceLanguage: 'zh-Hans' } } })
    })

    it('reads settings only for an automatic language and reports a settings failure without writing', async () => {
        const repository = memoryVocabulary()
        const load = vi.fn(() => Promise.reject(new Error('private settings path')))
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: { load }, session: fakeStorageArea() })
        expect(await handler({ version: 1, type: 'vocabulary.lookup', payload: { term: 'gift', sourceLanguage: 'de' } }, content)).toEqual({ version: 1, type: 'vocabulary.lookup', payload: {} })
        expect(load).not.toHaveBeenCalled()
        const response = await handler(collect('gift'), content)
        expect(response).toMatchObject({ type: 'error' })
        expect(JSON.stringify(response)).not.toContain('private')
        expect(repository.items).toEqual([])
    })

    it('ignores other extensions, unknown senders and unknown messages', async () => {
        const { handler, repository } = setup()
        expect(handler(collect('secret'), { ...panel, id: 'other' })).toBeUndefined()
        expect(handler(collect('secret'), { id: 'extension', url: 'file:///page.html', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler({ version: 1, type: 'vocabulary.export' }, panel)).toBeUndefined()
        expect(handler({ version: 1, type: 'history.list', payload: { limit: 5 } }, panel)).toBeUndefined()
        expect(repository.items).toHaveLength(0)
    })

    it('lets content scripts collect, look up and forget but not list, count or clear', async () => {
        const { handler, repository, session } = setup()
        const saved = await handler(collect('serendipity'), content)
        expect(saved).toMatchObject({ type: 'vocabulary.item', payload: { created: true, item: { term: 'serendipity', reviewCount: 0 } } })
        expect(session.data[VOCABULARY_REVISION_KEY]).toBe('revision-42')
        expect(await handler({ version: 1, type: 'vocabulary.lookup', payload: { term: 'Serendipity', sourceLanguage: 'auto' } }, content)).toMatchObject({ type: 'vocabulary.lookup', payload: { item: { term: 'serendipity' } } })
        expect(await handler({ version: 1, type: 'vocabulary.lookup', payload: { term: 'unknown', sourceLanguage: 'auto' } }, content)).toEqual({ version: 1, type: 'vocabulary.lookup', payload: {} })
        expect(handler({ version: 1, type: 'vocabulary.list', payload: { limit: 10 } }, content)).toBeUndefined()
        expect(handler({ version: 1, type: 'vocabulary.stats' }, content)).toBeUndefined()
        expect(handler({ version: 1, type: 'vocabulary.clear' }, content)).toBeUndefined()
        expect(repository.items).toHaveLength(1)
        expect(await handler({ version: 1, type: 'vocabulary.forget', id: repository.items[0]!.id }, content)).toEqual({ version: 1, type: 'ok' })
        expect(repository.items).toHaveLength(0)
    })

    it('serves every request for extension pages and signals changes', async () => {
        const { handler, repository, session } = setup()
        await handler(collect('one'), panel)
        await handler(collect('two'), options)
        expect(await handler({ version: 1, type: 'vocabulary.stats' }, options)).toEqual({ version: 1, type: 'vocabulary.stats', payload: { count: 2 } })
        const page = await handler({ version: 1, type: 'vocabulary.list', payload: { limit: 1 } }, panel)
        expect(page).toMatchObject({ type: 'vocabulary.page', payload: { items: [{ term: 'two' }], nextCursor: { id: expect.any(String) as string } } })
        const revisionBeforeRead = session.data[VOCABULARY_REVISION_KEY]
        expect(await handler({ version: 1, type: 'vocabulary.list', payload: { limit: 1 } }, panel)).toBeDefined()
        expect(session.data[VOCABULARY_REVISION_KEY]).toBe(revisionBeforeRead)
        expect(await handler({ version: 1, type: 'vocabulary.clear' }, options)).toEqual({ version: 1, type: 'ok' })
        expect(repository.items).toEqual([])
        expect(session.data[VOCABULARY_REVISION_KEY]).toBe('revision-42')
    })

    it('does not answer requests whose term fails the schema, and returns repository errors with safe messages', async () => {
        const { handler, repository } = setup()
        expect(handler(collect('x'.repeat(120)), panel)).toBeUndefined()
        expect(handler(collect('a' + String.fromCharCode(10) + 'b'), panel)).toBeUndefined()
        expect(handler(collect('   '), panel)).toBeUndefined()
        repository.failWith = new TranslationError('STORAGE_FAILED', 'The word could not be saved.', { cause: new Error('C:\\private\\path') })
        const response = await handler(collect('hello'), content)
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', retryable: true } } })
        expect(JSON.stringify(response)).not.toContain('private')
    })

    it('bumpVocabularyRevision writes the session key', async () => {
        const session = fakeStorageArea()
        await bumpVocabularyRevision(session, () => 'revision-7')
        expect(session.data[VOCABULARY_REVISION_KEY]).toBe('revision-7')
    })

    it('calls onChanged after every write so connected cards can refresh, and not after reads', async () => {
        const repository = memoryVocabulary()
        const session = fakeStorageArea()
        let pushes = 0
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session, createRevision: () => 'revision-42', onChanged: () => { pushes += 1 } })
        await handler(collect('one'), panel)
        expect(pushes).toBe(1)
        await handler({ version: 1, type: 'vocabulary.lookup', payload: { term: 'one', sourceLanguage: 'auto' } }, content)
        await handler({ version: 1, type: 'vocabulary.list', payload: { limit: 5 } }, panel)
        expect(pushes).toBe(1)
        await handler({ version: 1, type: 'vocabulary.forget', id: repository.items[0]!.id }, panel)
        expect(pushes).toBe(2)
        await handler({ version: 1, type: 'vocabulary.clear' }, options)
        expect(pushes).toBe(2)
        expect(session.data[VOCABULARY_REVISION_KEY]).toBe('revision-42')
    })

    it('answers a page with positions in its own text only while marking is on', async () => {
        const repository = memoryVocabulary()
        await repository.collect({ term: 'device', description: 'private explanation', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        await repository.collect({ term: 'secret', description: 'not on this page', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        const settings = memorySettings(TEST_SETTINGS), words = vi.spyOn(repository, 'words'), changed = vi.fn(), session = fakeStorageArea()
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings, session, onChanged: changed })
        const request = { version: 1, type: 'vocabulary.match', payload: { texts: [{ text: 'A device.', language: 'en' }, { text: 'Nothing here', language: 'auto' }] } }
        expect(TEST_SETTINGS.vocabulary.highlight).toBe(false)
        expect(await handler(request, content)).toEqual({ version: 1, type: 'vocabulary.matched', payload: { matches: [[], []] } })
        expect(words).not.toHaveBeenCalled()

        await settings.save({ ...(await settings.load()), vocabulary: { ...TEST_SETTINGS.vocabulary, highlight: true } })
        expect(await handler(request, content)).toEqual({ version: 1, type: 'vocabulary.matched', payload: { matches: [[2, 8], []] } })
        for (const sender of [panel, options, { ...content, id: 'other' }]) expect(handler(request, sender)).toBeUndefined()
        expect(handler({ ...request, payload: { texts: [] } }, content)).toBeUndefined()
        expect(changed).not.toHaveBeenCalled()
        expect(session.data).toEqual({})
        repository.failWith = new TranslationError('STORAGE_FAILED', 'The vocabulary could not be read.', { cause: new Error('private disk path'), reason: 'vocabulary-failed' })
        expect(await handler(request, content)).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED' } } })
    })

    it('imports a batch for the Options page only, reports the outcome and pushes the change', async () => {
        const repository = memoryVocabulary({ maxItems: 2 })
        const session = fakeStorageArea()
        let pushes = 0
        const handler = createVocabularyHandler({ frames: fakeFrameContext(), extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session, createRevision: () => 'revision-42', onChanged: () => { pushes += 1 } })
        const fileItem = (term: string, extra: Partial<VocabularyItemV1> = {}): VocabularyItemV1 => ({
            schemaVersion: 1, id: `file-${term}`, dedupeKey: 'f'.repeat(64), term, description: `${term} explained`, sourceLanguage: 'auto', targetLanguage: 'zh-Hans', createdAt: 500, updatedAt: 600, reviewCount: 0, ...extra,
        })
        const request = { version: 1, type: 'vocabulary.import', payload: { items: [fileItem('one'), fileItem('two'), fileItem('three')] } }
        // Neither the Side Panel nor a content script gets an answer for an import.
        expect(handler(request, panel)).toBeUndefined()
        expect(handler(request, content)).toBeUndefined()
        expect(repository.items).toHaveLength(0)
        expect(await handler(request, options)).toEqual({ version: 1, type: 'vocabulary.imported', payload: { added: 2, updated: 0, skipped: 0, overflow: 1 } })
        expect(repository.items.map((item) => item.term).sort()).toEqual(['one', 'two'])
        expect(pushes).toBe(1)
        expect(session.data[VOCABULARY_REVISION_KEY]).toBe('revision-42')
        expect(await handler({ version: 1, type: 'vocabulary.import', payload: { items: [fileItem('one')] } }, options)).toEqual({ version: 1, type: 'vocabulary.imported', payload: { added: 0, updated: 0, skipped: 1, overflow: 0 } })
        // Malformed batches are not answered at all.
        expect(handler({ version: 1, type: 'vocabulary.import', payload: { items: [] } }, options)).toBeUndefined()
        expect(handler({ version: 1, type: 'vocabulary.import', payload: { items: [fileItem('bad', { reviewCount: -1 })] } }, options)).toBeUndefined()
        repository.failWith = new TranslationError('STORAGE_FAILED', 'The vocabulary could not be imported.', { reason: 'vocabulary-failed', cause: new Error('C:\\private\\path') })
        const response = await handler({ version: 1, type: 'vocabulary.import', payload: { items: [fileItem('x')] } }, options)
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'vocabulary-failed' } } })
        expect(JSON.stringify(response)).not.toContain('private')
    })
})
