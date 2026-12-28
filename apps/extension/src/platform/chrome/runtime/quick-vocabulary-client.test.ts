import { describe, expect, it, vi } from 'vitest'
import { vocabularyItem } from '../../../test-utils/vocabulary'
import { createQuickVocabularyClient } from './quick-vocabulary-client'
import { RequestError } from './request-error'

describe('Quick vocabulary client', () => {
    it('forgets only with ok, rejecting valid but wrong replies, malformed replies and transport failure', async () => {
        for (const reply of [undefined, null, 'ok', { version: 2, type: 'ok' }, { version: 1, type: 'vocabulary.lookup', payload: {} },
            { version: 1, type: 'vocabulary.item', payload: { item: vocabularyItem('a'), created: true } }, { version: 1, type: 'vocabulary.stats', payload: { count: 1 } },
            { version: 1, type: 'error', payload: {} }]) {
            await expect(createQuickVocabularyClient(async () => reply).forget('a')).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        }
        const send = vi.fn(async () => ({ version: 1, type: 'ok' }))
        await expect(createQuickVocabularyClient(send).forget('a')).resolves.toBeUndefined()
        expect(send).toHaveBeenCalledWith({ version: 1, type: 'vocabulary.forget', id: 'a' })
        const error = { code: 'STORAGE_FAILED', message: 'Storage unavailable.', reason: 'vocabulary-failed', retryable: false }
        const failure = createQuickVocabularyClient(async () => ({ version: 1, type: 'error', payload: { error } })).forget('a')
        await expect(failure).rejects.toBeInstanceOf(RequestError)
        await expect(failure).rejects.toMatchObject({ error })
        const transport = new Error('Disconnected')
        await expect(createQuickVocabularyClient(() => Promise.reject(transport)).forget('a')).rejects.toBe(transport)
    })
    it('keeps the original collect/lookup result and optional subscription contract without list/clear access', async () => {
        const item = vocabularyItem('word')
        const stop = vi.fn()
        const subscribe = vi.fn(() => stop)
        const send = vi.fn(async (request: { type: string }) => request.type === 'vocabulary.collect'
            ? { version: 1, type: 'vocabulary.item', payload: { item, created: false } } : { version: 1, type: 'vocabulary.lookup', payload: { item } })
        const client = createQuickVocabularyClient(send, { subscribe })
        expect(await client.collect({ term: item.term, description: item.description, sourceLanguage: item.sourceLanguage, targetLanguage: item.targetLanguage })).toEqual({ item, created: false })
        expect(await client.lookup(item.term, 'de')).toEqual(item)
        expect(send).toHaveBeenLastCalledWith({ version: 1, type: 'vocabulary.lookup', payload: { term: item.term, sourceLanguage: 'de' } })
        const listener = vi.fn()
        client.subscribe?.(listener)()
        expect(subscribe).toHaveBeenCalledWith(listener)
        expect(stop).toHaveBeenCalledOnce()
        expect(client).not.toHaveProperty('list')
        expect(client).not.toHaveProperty('clear')
    })
})
