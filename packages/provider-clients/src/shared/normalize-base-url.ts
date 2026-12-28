import { TranslationError } from '@limid/core'
import { isPlainHttpAllowedHost } from './plain-http-hosts'

export interface NormalizedBaseUrl {
    url: URL
    /** Chrome host permission pattern, e.g. `https://api.openai.com/*`. */
    originPattern: string
}


/**
 * Parse and constrain a user-supplied base URL.
 *
 * - only http(s);
 * - plain http only for loopback and local-network hosts;
 * - no credentials, query or hash in the base;
 * - trailing slashes removed so endpoint joining is deterministic.
 */
export function normalizeBaseUrl(raw: string): NormalizedBaseUrl {
    let url: URL
    try {
        url = new URL(raw.trim())
    } catch {
        throw new TranslationError('CONFIG_INVALID', 'The provider base URL is not a valid URL.', { reason: 'base-url-invalid' })
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new TranslationError('CONFIG_INVALID', 'The provider base URL must use http or https.', { reason: 'base-url-scheme' })
    }
    if (url.protocol === 'http:' && !isPlainHttpAllowedHost(url.hostname)) {
        throw new TranslationError('CONFIG_INVALID', 'Plain http is only allowed for localhost and local network addresses.', { reason: 'base-url-insecure' })
    }
    if (url.username || url.password) {
        throw new TranslationError('CONFIG_INVALID', 'The provider base URL must not contain credentials.', { reason: 'base-url-credentials' })
    }
    if (url.search || url.hash) {
        throw new TranslationError('CONFIG_INVALID', 'The provider base URL must not contain a query string or fragment.', { reason: 'base-url-query' })
    }
    url.pathname = url.pathname.replace(/\/+$/, '')
    return { url, originPattern: `${url.protocol}//${url.host}/*` }
}

/** Append a path segment to a normalised base URL without doubling slashes. */
export function joinPath(base: URL, path: string): URL {
    const url = new URL(base.toString())
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
    return url
}

/** True when the base path already ends with one of the given segments (e.g. `/v1`). */
export function endsWithSegment(base: URL, segments: readonly string[]): boolean {
    const path = base.pathname.replace(/\/+$/, '')
    return segments.some((segment) => path === `/${segment}` || path.endsWith(`/${segment}`))
}
