import { MODELS_DEV_URL } from '@limid/model-capabilities/remote'
import { TranslationError } from '@limid/core'

/**
 * Downloads the models.dev catalog from the Options page.
 *
 * Nothing here reads business fields: the mapper in `@limid/model-capabilities`
 * turns the JSON into a `RemoteCatalogSnapshot`. A conditional request with the last
 * ETag is used so an unchanged catalog costs no re-write. models.dev serves
 * `Access-Control-Allow-Origin: *`, so no host permission is requested.
 */
export type FetchModelsDevResult =
    | { status: 'unchanged' }
    | { status: 'fetched'; json: unknown; etag?: string | undefined; fetchedAt: string }

export interface FetchModelsDevOptions {
    etag?: string | undefined
    url?: string | undefined
    fetch?: typeof globalThis.fetch
    now?: () => Date
    signal?: AbortSignal | undefined
}

export async function fetchModelsDev(options: FetchModelsDevOptions = {}): Promise<FetchModelsDevResult> {
    const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
    const url = options.url ?? MODELS_DEV_URL
    const headers: Record<string, string> = { accept: 'application/json' }
    if (options.etag) headers['if-none-match'] = options.etag
    let response: Response
    try {
        response = await fetchImpl(url, { method: 'GET', headers, credentials: 'omit', cache: 'no-store', ...(options.signal ? { signal: options.signal } : {}) })
    } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw new TranslationError('CANCELLED', 'The catalog download was cancelled.')
        throw new TranslationError('NETWORK_FAILED', 'Could not reach models.dev.')
    }
    if (response.status === 304) return { status: 'unchanged' }
    if (!response.ok) {
        throw new TranslationError('NETWORK_FAILED', `models.dev answered with HTTP ${response.status}.`, { status: response.status })
    }
    let json: unknown
    try {
        json = await response.json()
    } catch {
        throw new TranslationError('CONFIG_INVALID', 'models.dev did not return JSON.', { reason: 'catalog-invalid' })
    }
    const etag = response.headers.get('etag') ?? undefined
    return { status: 'fetched', json, ...(etag ? { etag } : {}), fetchedAt: (options.now ?? (() => new Date()))().toISOString() }
}
