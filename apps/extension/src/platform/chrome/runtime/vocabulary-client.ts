import {
    VOCABULARY_REVISION_KEY, vocabularyResponseSchema,
    type NewVocabularyEntry, type VocabularyItemV1, type VocabularyGenerationWord, type VocabularyListQuery, type VocabularyPage, type VocabularyRequest,
} from '@limid/contracts'
import type { StorageChangeEvents } from './history-client'
import { invalidResponse, RequestError } from './request-error'

/**
 * Extension-page client for the worker's `vocabulary.*` requests. Content
 * scripts use `quick-vocabulary-client` instead: the worker only answers the
 * collect / lookup / forget subset for them anyway.
 */
export interface VocabularyClient {
    collect(entry: NewVocabularyEntry): Promise<{ item: VocabularyItemV1; created: boolean }>
    lookup(term: string, sourceLanguage: string): Promise<VocabularyItemV1 | undefined>
    /** Local review operations; the worker answers these only for the Side Panel. */
    sample(): Promise<VocabularyItemV1[]>
    generationWords(): Promise<VocabularyGenerationWord[]>
    review(id: string): Promise<VocabularyItemV1 | undefined>
    forget(id: string): Promise<void>
    list(query: VocabularyListQuery): Promise<VocabularyPage>
    count(): Promise<number>
    clear(): Promise<void>
    /** Fires whenever the worker reports a vocabulary change, from any surface. */
    subscribe: (listener: () => void) => () => void
}

export function createVocabularyClient(send: (request: VocabularyRequest) => Promise<unknown>, events?: StorageChangeEvents): VocabularyClient {
    const call = async (request: VocabularyRequest) => {
        const parsed = vocabularyResponseSchema.safeParse(await send(request))
        if (!parsed.success) throw invalidResponse('The vocabulary service returned an invalid response.')
        if (parsed.data.type === 'error') throw new RequestError(parsed.data.payload.error)
        return parsed.data
    }
    return {
        async collect(entry) {
            const response = await call({ version: 1, type: 'vocabulary.collect', payload: entry })
            if (response.type !== 'vocabulary.item') throw invalidResponse('Unexpected vocabulary response.')
            return response.payload
        },
        async lookup(term, sourceLanguage) {
            const response = await call({ version: 1, type: 'vocabulary.lookup', payload: { term, sourceLanguage } })
            if (response.type !== 'vocabulary.lookup') throw invalidResponse('Unexpected vocabulary response.')
            return response.payload.item
        },
        async sample() {
            const response = await call({ version: 1, type: 'vocabulary.sample' })
            if (response.type !== 'vocabulary.page') throw invalidResponse('Unexpected vocabulary response.')
            return response.payload.items
        },
        async review(id) {
            const response = await call({ version: 1, type: 'vocabulary.review', id })
            if (response.type !== 'vocabulary.reviewed') throw invalidResponse('Unexpected vocabulary response.')
            return response.payload.item
        },
        async generationWords() {
            const response = await call({ version: 1, type: 'vocabulary.generation.words' })
            if (response.type !== 'vocabulary.generation.words') throw invalidResponse('Unexpected vocabulary response.')
            return response.payload.items
        },
        async forget(id) {
            const response = await call({ version: 1, type: 'vocabulary.forget', id })
            if (response.type !== 'ok') throw invalidResponse('Unexpected vocabulary response.')
        },
        async list(query) {
            const response = await call({ version: 1, type: 'vocabulary.list', payload: query })
            if (response.type !== 'vocabulary.page') throw invalidResponse('Unexpected vocabulary response.')
            return response.payload
        },
        async count() {
            const response = await call({ version: 1, type: 'vocabulary.stats' })
            if (response.type !== 'vocabulary.stats') throw invalidResponse('Unexpected vocabulary response.')
            return response.payload.count
        },
        async clear() {
            const response = await call({ version: 1, type: 'vocabulary.clear' })
            if (response.type !== 'ok') throw invalidResponse('Unexpected vocabulary response.')
        },
        subscribe(listener) {
            const source = events ?? chrome.storage.onChanged
            const onChanged = (changes: Record<string, unknown>, areaName: string): void => {
                if (areaName === 'session' && VOCABULARY_REVISION_KEY in changes) listener()
            }
            source.addListener(onChanged)
            return () => source.removeListener(onChanged)
        },
    }
}
