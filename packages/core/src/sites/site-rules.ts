/**
 * Site exclusion rules: one rule is a host name that covers itself and every
 * subdomain. Pure `URL`-only functions shared by the Options page (validation
 * while typing) and the worker (matching the sender URL, normalising the
 * context-menu host). Never imported by the content kernel or the Quick UI:
 * pages only ever learn a boolean.
 *
 * The label rules are duplicated in contracts (`siteRuleSchema`); a test keeps
 * the two aligned so this module depends on nothing but `URL`.
 */
export const MAX_SITE_RULE_LENGTH = 253

/** Core compiles without DOM or Node typings; `URL` is a WHATWG global in every runtime we target. */
interface ParsedUrl {
    readonly protocol: string
    readonly hostname: string
}
declare const URL: new (url: string) => ParsedUrl

export type SiteRuleResult = { ok: true; rule: string } | { ok: false; reason: 'empty' | 'invalid' }

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const IPV6_LITERAL = /^\[[0-9a-f:.]+\]$/

function stripTrailingDot(hostname: string): string {
    return hostname.endsWith('.') ? hostname.slice(0, -1) : hostname
}

/** True for a normalised host name (lowercase labels, punycode, no port) or a bracketed IPv6 literal. */
export function isValidSiteRule(rule: string): boolean {
    if (rule.length === 0 || rule.length > MAX_SITE_RULE_LENGTH) return false
    if (IPV6_LITERAL.test(rule)) return true
    return rule.split('.').every((label) => LABEL.test(label))
}

/**
 * Turn user input into a stored rule: trims, accepts a full http(s) URL or a
 * `*.` prefix, keeps only the host name (lowercase, punycode, no port, no
 * trailing dot) and rejects anything that is not a valid host.
 */
export function normalizeSiteRule(input: string): SiteRuleResult {
    const trimmed = input.trim()
    if (!trimmed) return { ok: false, reason: 'empty' }
    const candidate = trimmed.startsWith('*.') ? trimmed.slice(2) : trimmed
    // A bare path would otherwise parse as `https:///docs` and yield the host "docs".
    if (candidate.startsWith('/') || candidate.startsWith('\\')) return { ok: false, reason: 'invalid' }
    let url: ParsedUrl
    try {
        url = new URL(SCHEME.test(candidate) ? candidate : 'https://' + candidate)
    } catch {
        return { ok: false, reason: 'invalid' }
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'invalid' }
    const host = stripTrailingDot(url.hostname)
    return isValidSiteRule(host) ? { ok: true, rule: host } : { ok: false, reason: 'invalid' }
}

/** A rule matches its own host and every subdomain, never a host that merely ends with the same letters. */
export function siteRuleMatches(hostname: string, rule: string): boolean {
    return hostname === rule || hostname.endsWith('.' + rule)
}

/** Only http(s) pages can be excluded; unparsable URLs, other schemes and an empty rule list never match. */
export function isSiteExcluded(url: string, rules: readonly string[]): boolean {
    if (rules.length === 0) return false
    let parsed: ParsedUrl
    try {
        parsed = new URL(url)
    } catch {
        return false
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const hostname = stripTrailingDot(parsed.hostname)
    return rules.some((rule) => siteRuleMatches(hostname, rule))
}
