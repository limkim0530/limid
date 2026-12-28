import type { NewVocabularyEntry, VocabularyItemV1, VocabularyQuickResponse } from '@limid/contracts'
import { invalidResponse, RequestError } from './request-error'

/**
 * The Quick UI's view of the vocabulary: save, look up and forget the term on
 * its own card. It never lists or clears.
 *
 * Deliberately avoids importing the zod schemas: like the translation port
 * client, the page bundle stays free of the contract module graph (which
 * carries the settings and history schemas), and the worker is a trusted
 * sender, so a structural guard is enough. Inbound requests are validated by
 * the worker with the full schema.
 */
export interface QuickVocabularyClient {
    collect(entry: NewVocabularyEntry): Promise<{ item: VocabularyItemV1; created: boolean }>
    lookup(term: string, sourceLanguage: string): Promise<VocabularyItemV1 | undefined>
    forget(id: string): Promise<void>
    /** Fires when the vocabulary changed on any surface (pushed by the worker over the settings port). */
    subscribe?: (listener: () => void) => () => void
}

type QuickRequest =
    | { version: 1; type: 'vocabulary.collect'; payload: NewVocabularyEntry }
    | { version: 1; type: 'vocabulary.lookup'; payload: { term: string; sourceLanguage: string } }
    | { version: 1; type: 'vocabulary.forget'; id: string }

function asQuickResponse(raw: unknown): VocabularyQuickResponse | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined
    const candidate = raw as { version?: unknown; type?: unknown; payload?: unknown }
    if (candidate.version !== 1 || typeof candidate.type !== 'string') return undefined
    switch (candidate.type) {
        case 'ok':
            return { version: 1, type: 'ok' }
        case 'error': {
            const error = (candidate.payload as { error?: { code?: unknown; message?: unknown } } | undefined)?.error
            if (!error || typeof error.code !== 'string' || typeof error.message !== 'string') return undefined
            return raw as VocabularyQuickResponse
        }
        case 'vocabulary.item': {
            const payload = candidate.payload as { item?: { id?: unknown; term?: unknown }; created?: unknown } | undefined
            if (!payload || typeof payload.created !== 'boolean' || typeof payload.item?.id !== 'string' || typeof payload.item.term !== 'string') return undefined
            return raw as VocabularyQuickResponse
        }
        case 'vocabulary.lookup': {
            const payload = candidate.payload as { item?: { id?: unknown; term?: unknown } } | undefined
            if (!payload || (payload.item !== undefined && (typeof payload.item.id !== 'string' || typeof payload.item.term !== 'string'))) return undefined
            return raw as VocabularyQuickResponse
        }
        default:
            return undefined
    }
}

export function createQuickVocabularyClient(
    send: (request: QuickRequest) => Promise<unknown>,
    options: { subscribe?: (listener: () => void) => () => void } = {}
): QuickVocabularyClient {
    const call = async (request: QuickRequest): Promise<VocabularyQuickResponse> => {
        const response = asQuickResponse(await send(request))
        if (!response) throw invalidResponse('The vocabulary service returned an invalid response.')
        if (response.type === 'error') throw new RequestError(response.payload.error)
        return response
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
        async forget(id) {
            const response = await call({ version: 1, type: 'vocabulary.forget', id })
            if (response.type !== 'ok') throw invalidResponse('Unexpected vocabulary response.')
        },
        ...(options.subscribe ? { subscribe: options.subscribe } : {}),
    }
}
