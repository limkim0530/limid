import { PROVIDER_MODELS_MAX_IDS, PROVIDER_MODELS_MAX_PAGES, type ProviderModelsDraft, type ProviderModelsResult } from '@limid/contracts/provider-models'
import { TranslationError } from '@limid/core'
import type { FetchLike } from '../fetch-like'
import { parseRetryAfter } from '../shared/http-errors'
import { buildProviderModelsRequest, modelListPageUrl } from './requests'
import { checkModelsAbort, invalidModelsResponse, parseModelListPage, readModelListBody } from './response'

function modelListHttpError(response: Response): TranslationError {
    const status = response.status
    if (response.type === 'opaqueredirect' || response.redirected || (status >= 300 && status < 400)) {
        return new TranslationError('CONFIG_INVALID', 'The model list request was redirected. Check the base URL.', { reason: 'models-redirect-blocked' })
    }
    if (status === 401 || status === 403) return new TranslationError('AUTH_INVALID', 'The service rejected the API key.', { status, reason: 'models-auth-invalid' })
    if (status === 404 || status === 405) return new TranslationError('CONFIG_INVALID', 'This service did not provide a model list. You can enter a model ID manually.', { status, reason: 'models-list-unavailable' })
    if (status === 429) {
        const parsed = parseRetryAfter(response.headers.get('retry-after'))
        const retryAfter = parsed !== undefined && Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 86400 ? parsed : undefined
        return new TranslationError('RATE_LIMITED', 'The service is rate limiting model list requests.', { status, reason: 'models-rate-limited', ...(retryAfter === undefined ? {} : { retryAfter }) })
    }
    if (status >= 500 && status <= 599) return new TranslationError('PROVIDER_UNAVAILABLE', 'The service is temporarily unavailable.', { status, reason: 'models-provider-unavailable' })
    return new TranslationError('CONFIG_INVALID', 'The service rejected the model list request. You can enter a model ID manually.', { reason: 'models-request-rejected', ...(status >= 100 && status <= 599 ? { status } : {}) })
}

export interface DiscoverProviderModelsOptions { signal: AbortSignal; onActivity?: () => void }

/** IDs only. No generation compiler, capability inference, retry or alternate endpoint. */
export async function discoverProviderModels(connection: ProviderModelsDraft, fetch: FetchLike, options: DiscoverProviderModelsOptions): Promise<ProviderModelsResult> {
    const request = buildProviderModelsRequest(connection)
    const signal = options.signal
    const touch = options.onActivity ?? (() => undefined)
    const ids: string[] = []
    const seen = new Set<string>()
    const cursors = new Set<string>()
    const budget = { used: 0 }
    let next: string | undefined
    try {
        for (let page = 1; page <= PROVIDER_MODELS_MAX_PAGES; page++) {
            checkModelsAbort(signal)
            const response = await fetch(modelListPageUrl(request.url, request.family, next), {
                method: 'GET', headers: { ...request.headers }, signal, credentials: 'omit', cache: 'no-store', redirect: 'manual',
            })
            if (signal.aborted) {
                void response.body?.cancel().catch(() => undefined)
                checkModelsAbort(signal)
            }
            touch()
            if (response.status !== 200 || response.type === 'opaqueredirect' || response.redirected) {
                void response.body?.cancel().catch(() => undefined)
                throw modelListHttpError(response)
            }
            if (response.headers.get('content-type')?.toLowerCase().includes('text/html')) {
                void response.body?.cancel().catch(() => undefined)
                throw invalidModelsResponse()
            }
            const parsed = parseModelListPage(await readModelListBody(response, budget, signal, touch), request.family, request.dialect)
            checkModelsAbort(signal)
            if (parsed.next !== undefined && cursors.has(parsed.next)) throw invalidModelsResponse()
            let dropped = false
            for (const id of parsed.ids) {
                if (seen.has(id)) continue
                if (ids.length < PROVIDER_MODELS_MAX_IDS) { seen.add(id); ids.push(id) }
                else dropped = true
            }
            if (dropped || parsed.truncated || (parsed.next !== undefined && (ids.length === PROVIDER_MODELS_MAX_IDS || page === PROVIDER_MODELS_MAX_PAGES))) {
                return { modelIds: ids, truncated: true }
            }
            if (parsed.next === undefined) return { modelIds: ids, truncated: false }
            next = parsed.next
            cursors.add(next)
        }
        throw invalidModelsResponse()
    } catch (error) {
        checkModelsAbort(signal)
        if (error instanceof TranslationError) throw error
        throw new TranslationError('NETWORK_FAILED', 'Could not get model IDs. You can try again or enter one manually.', { reason: 'models-network-failed' })
    }
}
