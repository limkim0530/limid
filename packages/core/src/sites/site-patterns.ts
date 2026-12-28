import type { SelectionSettings, SiteOverride, SitesSettings } from '@limid/contracts'
import { isValidSiteRule, normalizeSiteRule, siteRuleMatches, type SiteRuleResult } from './site-rules'

export const MAX_SITE_PATTERN_LENGTH = 1_024
interface ParsedPage { protocol: string; hostname: string; pathname: string; username: string; password: string }
declare const URL: new (url: string) => ParsedPage

function parsePage(input: string): ParsedPage | undefined {
    try {
        const page = new URL(input)
        return page.protocol === 'https:' || page.protocol === 'http:' ? page : undefined
    } catch { return undefined }
}

/** Host canonicalisation deliberately remains separate: the context menu disables the whole host. */
export function normalizeSitePattern(input: string): SiteRuleResult {
    const trimmed = input.trim()
    if (!trimmed) return { ok: false, reason: 'empty' }
    if (/[\s\\]/.test(trimmed) || trimmed.startsWith('/')) return { ok: false, reason: 'invalid' }
    if (/^https?:\/\/(?:\/|$)/i.test(trimmed)) return { ok: false, reason: 'invalid' }
    const candidate = trimmed.replace(/^(https?:\/\/)?\*\./i, '$1')
    const page = parsePage(/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? candidate : 'https://' + candidate)
    if (!page || page.username || page.password) return { ok: false, reason: 'invalid' }
    const host = normalizeSiteRule(candidate)
    if (!host.ok) return host
    const path = page.pathname === '/' ? '' : page.pathname
    const rule = host.rule + path
    return rule.length <= MAX_SITE_PATTERN_LENGTH ? { ok: true, rule } : { ok: false, reason: 'invalid' }
}

/** Greedy wildcard matcher. User input is never compiled into a regular expression. */
function globMatches(text: string, pattern: string): boolean {
    let cursor = 0
    let token = 0
    let star = -1
    let retry = 0
    while (cursor < text.length) {
        if (pattern[token] === '*') { star = token++; retry = cursor }
        else if (token < pattern.length && pattern[token] === text[cursor]) { cursor++; token++ }
        else if (star >= 0) { token = star + 1; cursor = ++retry }
        else return false
    }
    while (pattern[token] === '*') token++
    return token === pattern.length
}

function matches(page: ParsedPage, pattern: string): boolean {
    const slash = pattern.indexOf('/')
    const host = slash < 0 ? pattern : pattern.slice(0, slash)
    if (!isValidSiteRule(host) || !siteRuleMatches(page.hostname.replace(/\.$/, ''), host)) return false
    if (slash < 0) return true
    const path = pattern.slice(slash)
    if (path.includes('*')) return globMatches(page.pathname, path)
    return page.pathname === path || page.pathname.startsWith(path.endsWith('/') ? path : path + '/')
}

export function sitePatternMatches(url: string, pattern: string): boolean {
    const page = parsePage(url)
    return page !== undefined && matches(page, pattern)
}

function specificity(pattern: string): [number, number] {
    const slash = pattern.indexOf('/')
    return [slash < 0 ? pattern.length : slash, slash < 0 ? 0 : pattern.slice(slash).replace(/\*/g, '').length]
}

/** Each field inherits independently; the earlier entry wins a specificity tie. */
export function resolveSiteOverrides(url: string, overrides: readonly SiteOverride[]): Omit<SiteOverride, 'pattern'> {
    const page = parsePage(url)
    if (!page) return {}
    const sorted = overrides.filter((item) => matches(page, item.pattern)).sort((a, b) => {
        const left = specificity(a.pattern)
        const right = specificity(b.pattern)
        return right[0] - left[0] || right[1] - left[1]
    })
    const resolved: Omit<SiteOverride, 'pattern'> = {}
    for (const item of sorted) {
        if (resolved.sourceLanguage === undefined && item.sourceLanguage !== undefined) resolved.sourceLanguage = item.sourceLanguage
        if (resolved.targetLanguage === undefined && item.targetLanguage !== undefined) resolved.targetLanguage = item.targetLanguage
        if (resolved.actionId === undefined && item.actionId !== undefined) resolved.actionId = item.actionId
        if (resolved.inputControls === undefined && item.inputControls !== undefined) resolved.inputControls = item.inputControls
        if (resolved.autoOpen === undefined && item.autoOpen !== undefined) resolved.autoOpen = item.autoOpen
        if (resolved.theme === undefined && item.theme !== undefined) resolved.theme = item.theme
        if (resolved.model === undefined && item.model !== undefined) resolved.model = item.model
    }
    return resolved
}

/**
 * The page verdict and the effective selection switches. Site preferences refine the global switches field by field
 * but can never enable a page. Translating on selection needs a page that is on at all, so it reads false wherever the
 * verdict is off; the text-control switch keeps its value because `selection.get` for the context menu still answers
 * on such pages.
 */
export function resolveSitePolicy(url: string, sites: SitesSettings, defaults: SelectionSettings): { enabled: boolean; inputControls: boolean; autoOpen: boolean } {
    const page = parsePage(url)
    const enabled = !!page && !sites.paused && !sites.excluded.some((rule) => matches(page, rule))
        && (sites.mode === 'exclude' || sites.included.some((rule) => matches(page, rule)))
    const override = resolveSiteOverrides(url, sites.overrides)
    return { enabled, inputControls: override.inputControls ?? defaults.inputControls, autoOpen: enabled && (override.autoOpen ?? defaults.autoOpen) }
}
