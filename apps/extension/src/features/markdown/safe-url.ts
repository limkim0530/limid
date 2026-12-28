/**
 * Link policy for rendered results.
 *
 * Only absolute http:, https: and mailto: destinations become anchors.
 * Everything else (javascript:, data:, vbscript:, relative paths, garbage)
 * is rendered as plain text. Relative paths never pass because the base is a
 * placeholder origin that is not in the allow list.
 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const PLACEHOLDER_BASE = 'https://invalid.local/'

export function safeHref(href: string | null | undefined): string | undefined {
    if (!href) return undefined
    let url: URL
    try {
        url = new URL(href, PLACEHOLDER_BASE)
    } catch {
        return undefined
    }
    if (!ALLOWED_PROTOCOLS.has(url.protocol)) return undefined
    if (url.protocol !== 'mailto:' && url.hostname === 'invalid.local') return undefined
    return url.href
}
