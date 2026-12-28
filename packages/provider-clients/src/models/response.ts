import {
    isModelListScalar, isProviderModelId, PROVIDER_MODELS_CURSOR_LENGTH, PROVIDER_MODELS_MAX_ROWS,
    PROVIDER_MODELS_TOTAL_BYTES, type ProviderModelsDraft,
} from '@limid/contracts/provider-models'
import { TranslationError } from '@limid/core'
import type { ModelsFamily } from './requests'

export function invalidModelsResponse(reason = 'models-response-invalid'): TranslationError {
    return new TranslationError('CONFIG_INVALID', 'The service returned an invalid model list. You can enter a model ID manually.', { reason })
}

export function checkModelsAbort(signal: AbortSignal): void {
    if (signal.aborted) throw signal.reason instanceof TranslationError ? signal.reason : new TranslationError('CANCELLED', 'Model discovery was cancelled.', { reason: 'models-cancelled' })
}

export interface ModelsByteBudget { used: number }

/** No text() fallback: actual chunks, rather than a claimed Content-Length, bound memory. */
export async function readModelListBody(response: Response, budget: ModelsByteBudget, signal: AbortSignal, onActivity: () => void): Promise<unknown> {
    if (!response.body) throw invalidModelsResponse()
    const reader = response.body.getReader()
    const onAbort = (): void => { void reader.cancel().catch(() => undefined) }
    signal.addEventListener('abort', onAbort)
    let ended = false
    try {
        checkModelsAbort(signal)
        const declared = response.headers.get('content-length')
        if (declared !== null && /^\d+$/.test(declared)) {
            const size = Number(declared)
            if (size > PROVIDER_MODELS_TOTAL_BYTES - budget.used) throw invalidModelsResponse('models-response-too-large')
        }
        const decoder = new TextDecoder('utf-8', { fatal: true })
        let text = ''
        for (;;) {
            const chunk = await reader.read()
            checkModelsAbort(signal)
            if (chunk.done) { ended = true; break }
            onActivity()
            budget.used += chunk.value.byteLength
            if (budget.used > PROVIDER_MODELS_TOTAL_BYTES) throw invalidModelsResponse('models-response-too-large')
            try { text += decoder.decode(chunk.value, { stream: true }) } catch { throw invalidModelsResponse() }
        }
        try { text += decoder.decode(); return JSON.parse(text) as unknown } catch { throw invalidModelsResponse() }
    } finally {
        signal.removeEventListener('abort', onAbort)
        if (!ended) void reader.cancel().catch(() => undefined)
        reader.releaseLock()
    }
}

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cursor(value: unknown): string {
    if (typeof value !== 'string' || value.length === 0 || value.length > PROVIDER_MODELS_CURSOR_LENGTH || !isModelListScalar(value)) throw invalidModelsResponse()
    return value
}

export interface ModelsPage { ids: string[]; next?: string; truncated: boolean }

/** Validate the entire page before publishing even its capacity-limited prefix. */
export function parseModelListPage(value: unknown, family: ModelsFamily, dialect: ProviderModelsDraft['dialect']): ModelsPage {
    const customGemini = family === 'gemini' && dialect === 'custom'
    if (!record(value) || (Object.hasOwn(value, 'error') && !(customGemini && value.error === null))) throw invalidModelsResponse()
    if (family === 'gemini' && ['data', 'has_more', 'last_id', 'choices', 'candidates'].some(key => Object.hasOwn(value, key))) throw invalidModelsResponse()
    const rows = family === 'gemini' && !Object.hasOwn(value, 'models') ? [] : value[family === 'gemini' ? 'models' : 'data']
    if (!Array.isArray(rows) || rows.length > PROVIDER_MODELS_MAX_ROWS) throw invalidModelsResponse()
    const ids = rows.map((row: unknown) => {
        if (!record(row)) throw invalidModelsResponse()
        const raw = family === 'gemini' ? row.name : row.id
        if (typeof raw !== 'string') throw invalidModelsResponse()
        let id = raw
        if (family === 'gemini') {
            if (raw.startsWith('models/')) id = raw.slice('models/'.length)
            else if (!customGemini || raw.includes('/')) throw invalidModelsResponse()
        }
        if (!isProviderModelId(id)) throw invalidModelsResponse()
        return id
    })
    if (family === 'openai') {
        if (Object.hasOwn(value, 'has_more') && typeof value.has_more !== 'boolean') throw invalidModelsResponse()
        return { ids, truncated: value.has_more === true }
    }
    if (family === 'anthropic') {
        if (typeof value.has_more !== 'boolean') throw invalidModelsResponse()
        if (value.has_more) {
            if (ids.length === 0) throw invalidModelsResponse()
            return { ids, next: cursor(value.last_id), truncated: false }
        }
        if (Object.hasOwn(value, 'last_id') && value.last_id !== null && typeof value.last_id !== 'string') throw invalidModelsResponse()
        return { ids, truncated: false }
    }
    if (!Object.hasOwn(value, 'nextPageToken') || value.nextPageToken === '' || (customGemini && value.nextPageToken === null)) return { ids, truncated: false }
    return { ids, next: cursor(value.nextPageToken), truncated: false }
}
