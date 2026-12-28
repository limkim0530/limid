import { normalizeBaseUrl } from './normalize-base-url'

/** Whether a key entered for one address may be used at the other. */
export function sameAddress(left: string, right: string): boolean {
    if (left === right) return true
    try {
        return normalizeBaseUrl(left).url.href === normalizeBaseUrl(right).url.href
    } catch {
        return false
    }
}
