import { VOCABULARY_REVISION_KEY, type VocabularyItemV1, type VocabularyRequest } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { RequestError } from './request-error'
import { createVocabularyClient } from './vocabulary-client'

const item: VocabularyItemV1 = {
    schemaVersion: 1, id: 'v1', dedupeKey: 'b'.repeat(64), term: 'hello', description: '你好',
    sourceLanguage: 'en', targetLanguage: 'zh-Hans', createdAt: 1, updatedAt: 2, reviewCount: 3,
}

describe('vocabulary review client', () => {
    it('validates the full writing projection and rejects every unexpected response', async () => {
        const projection = { id: item.id, term: item.term, sourceLanguage: item.sourceLanguage, reviewCount: item.reviewCount }
        const send = vi.fn(async () => ({ version: 1, type: 'vocabulary.generation.words', payload: { items: [projection] } }))
        expect(await createVocabularyClient(send).generationWords()).toEqual([projection])
        expect(send).toHaveBeenCalledWith({ version: 1, type: 'vocabulary.generation.words' })
        for (const reply of [undefined, { version: 1, type: 'vocabulary.page', payload: { items: [item], truncated: false } },
            { version: 1, type: 'vocabulary.generation.words', payload: { items: [item] } },
            { version: 1, type: 'vocabulary.generation.words', payload: { items: [projection, projection] } },
            { version: 1, type: 'vocabulary.generation.words', payload: { items: [{ id: 'v1', term: 'hello', sourceLanguage: 'en' }] } }]) {
            await expect(createVocabularyClient(async () => reply).generationWords()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        }
        const error = { code: 'STORAGE_FAILED', message: 'Storage unavailable.', reason: 'vocabulary-failed', retryable: true }
        await expect(createVocabularyClient(async () => ({ version: 1, type: 'error', payload: { error } })).generationWords()).rejects.toMatchObject({ error })
    })
    it('samples words and returns the updated or deleted item after a review', async () => {
        const requests: VocabularyRequest[] = []
        let deleted = false
        const client = createVocabularyClient((request) => {
            requests.push(request)
            return Promise.resolve(request.type === 'vocabulary.sample'
                ? { version: 1, type: 'vocabulary.page', payload: { items: [item], truncated: false } }
                : { version: 1, type: 'vocabulary.reviewed', payload: deleted ? {} : { item } })
        })
        expect(await client.sample()).toEqual([item])
        expect(await client.review(item.id)).toEqual(item)
        deleted = true
        expect(await client.review(item.id)).toBeUndefined()
        expect(requests).toEqual([
            { version: 1, type: 'vocabulary.sample' },
            { version: 1, type: 'vocabulary.review', id: 'v1' },
            { version: 1, type: 'vocabulary.review', id: 'v1' },
        ])
    })

    it('rejects malformed or unexpected replies and propagates public failures', async () => {
        for (const response of [undefined, { version: 1, type: 'ok' }, { version: 1, type: 'vocabulary.reviewed', payload: { item: { ...item, reviewCount: -1 } } }]) {
            const client = createVocabularyClient(() => Promise.resolve(response))
            await expect(client.sample()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
            await expect(client.review('v1')).rejects.toBeInstanceOf(RequestError)
        }
        const error = { code: 'STORAGE_FAILED', message: 'Storage unavailable.', reason: 'vocabulary-failed', retryable: true }
        const client = createVocabularyClient(() => Promise.resolve({ version: 1, type: 'error', payload: { error } }))
        await expect(client.review('v1')).rejects.toMatchObject({ error })
    })
})

describe('vocabulary modification replies and revisions', () => {
    it.each(['forget', 'clear'] as const)('accepts only ok for %s, preserves public errors and transport failures', async (operation) => {
        const invoke = (client: ReturnType<typeof createVocabularyClient>) => operation === 'forget' ? client.forget('v1') : client.clear()
        for (const reply of [undefined, { version: 1, type: 'vocabulary.lookup', payload: {} }, { version: 1, type: 'vocabulary.stats', payload: { count: 1 } },
            { version: 1, type: 'vocabulary.item', payload: { item, created: true } }, { version: 1, type: 'vocabulary.page', payload: { items: [item], truncated: false } }]) {
            await expect(invoke(createVocabularyClient(async () => reply))).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        }
        const requests: VocabularyRequest[] = []
        await expect(invoke(createVocabularyClient(async (request) => { requests.push(request); return { version: 1, type: 'ok' } }))).resolves.toBeUndefined()
        expect(requests).toEqual([operation === 'forget' ? { version: 1, type: 'vocabulary.forget', id: 'v1' } : { version: 1, type: 'vocabulary.clear' }])
        const error = { code: 'STORAGE_FAILED', message: 'Storage unavailable.', reason: 'vocabulary-failed', retryable: true }
        await expect(invoke(createVocabularyClient(async () => ({ version: 1, type: 'error', payload: { error } })))).rejects.toMatchObject({ error })
        const transport = new Error('Disconnected')
        await expect(invoke(createVocabularyClient(() => Promise.reject(transport)))).rejects.toBe(transport)
    })
    it('treats missing, legacy number and random string changes as notifications only in the session area, and unsubscribes', () => {
        const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>()
        const client = createVocabularyClient(async () => undefined, { addListener: (fn) => { listeners.add(fn) }, removeListener: (fn) => { listeners.delete(fn) } })
        const changed = vi.fn()
        const stop = client.subscribe(changed)
        for (const area of ['local', 'sync']) for (const fn of listeners) fn({ [VOCABULARY_REVISION_KEY]: { newValue: 'new' } }, area)
        for (const fn of listeners) fn({ 'history.revision': {} }, 'session')
        expect(changed).not.toHaveBeenCalled()
        for (const value of [undefined, 42, 'revision-uuid']) for (const fn of listeners) fn({ [VOCABULARY_REVISION_KEY]: { newValue: value } }, 'session')
        expect(changed).toHaveBeenCalledTimes(3)
        stop()
        expect(listeners.size).toBe(0)
    })
})
