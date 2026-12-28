import { MAX_SITE_RULE_LENGTH as CONTRACT_MAX_SITE_RULE_LENGTH, siteRuleSchema } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { isSiteExcluded, isValidSiteRule, MAX_SITE_RULE_LENGTH, normalizeSiteRule, siteRuleMatches } from './site-rules'

const accepted = (input: string): string => {
    const result = normalizeSiteRule(input)
    if (!result.ok) throw new Error(`expected ${JSON.stringify(input)} to be accepted, got ${result.reason}`)
    return result.rule
}

describe('normalizeSiteRule', () => {
    it('keeps the local length limit equal to the contract constant', () => {
        expect(MAX_SITE_RULE_LENGTH).toBe(CONTRACT_MAX_SITE_RULE_LENGTH)
    })

    it('lowercases, trims and keeps plain host names', () => {
        expect(accepted('example.com')).toBe('example.com')
        expect(accepted('  Docs.Example.COM  ')).toBe('docs.example.com')
        expect(accepted('localhost')).toBe('localhost')
        expect(accepted('127.0.0.1')).toBe('127.0.0.1')
        expect(accepted('[::1]')).toBe('[::1]')
        expect(accepted('a-b.example.com')).toBe('a-b.example.com')
    })

    it('accepts full URLs, a wildcard prefix, ports and trailing dots and keeps only the host', () => {
        expect(accepted('https://Docs.Example.com/path?q=1#hash')).toBe('docs.example.com')
        expect(accepted('http://localhost:3000/')).toBe('localhost')
        expect(accepted('*.example.com')).toBe('example.com')
        expect(accepted('example.com:8443')).toBe('example.com')
        expect(accepted('example.com.')).toBe('example.com')
        expect(accepted('example.com/docs/page')).toBe('example.com')
        expect(accepted('http://[::1]:8080/x')).toBe('[::1]')
    })

    it('stores internationalised names as punycode', () => {
        const idn = String.fromCharCode(0x4f8b, 0x5b50) + '.' + String.fromCharCode(0x6d4b, 0x8bd5)
        expect(accepted(idn)).toBe('xn--fsqu00a.xn--0zwm56d')
        expect(accepted('https://' + idn + '/page')).toBe('xn--fsqu00a.xn--0zwm56d')
        expect(accepted('xn--fsqu00a.xn--0zwm56d')).toBe('xn--fsqu00a.xn--0zwm56d')
    })

    it('reports empty input separately from invalid input', () => {
        expect(normalizeSiteRule('')).toEqual({ ok: false, reason: 'empty' })
        expect(normalizeSiteRule('   \t ')).toEqual({ ok: false, reason: 'empty' })
    })

    it('rejects whitespace, wildcards anywhere but the prefix, bad labels, other schemes and bare paths', () => {
        const longLabel = 'a'.repeat(64) + '.com'
        const tooLong = Array.from({ length: 64 }, () => 'abc').join('.')
        for (const input of ['example .com', '*example.com', 'a.*.com', '*.', '*', '-bad.com', 'bad-.com', longLabel, tooLong, 'javascript:alert(1)', 'javascript://example.com', 'file:///etc/hosts', 'chrome://settings', '/docs/page', 'https://', 'http://', 'exa_mple.com', 'example..com', '.example.com']) {
            expect(normalizeSiteRule(input), JSON.stringify(input)).toEqual({ ok: false, reason: 'invalid' })
        }
        expect(tooLong.length).toBeGreaterThan(MAX_SITE_RULE_LENGTH)
    })

    it('accepts a host right at the length limit and rejects one label beyond it', () => {
        const label = 'a'.repeat(63)
        const atLimit = [label, label, label, 'a'.repeat(61)].join('.')
        expect(atLimit.length).toBe(MAX_SITE_RULE_LENGTH)
        expect(accepted(atLimit)).toBe(atLimit)
        expect(normalizeSiteRule(atLimit + '.a')).toEqual({ ok: false, reason: 'invalid' })
    })

    it('always produces a rule the contract schema accepts, and is idempotent', () => {
        const idn = String.fromCharCode(0x4f8b, 0x5b50) + '.' + String.fromCharCode(0x6d4b, 0x8bd5)
        for (const input of ['example.com', 'Docs.Example.com', 'https://Docs.Example.com/path', '*.example.com', 'localhost', '127.0.0.1', '[::1]', 'example.com:8080', 'example.com.', idn, 'a-b.c-d.example']) {
            const rule = accepted(input)
            expect(siteRuleSchema.safeParse(rule).success, rule).toBe(true)
            expect(isValidSiteRule(rule), rule).toBe(true)
            expect(accepted(rule)).toBe(rule)
        }
    })
})

describe('siteRuleMatches', () => {
    it('matches the host itself and every subdomain level', () => {
        expect(siteRuleMatches('example.com', 'example.com')).toBe(true)
        expect(siteRuleMatches('www.example.com', 'example.com')).toBe(true)
        expect(siteRuleMatches('a.b.example.com', 'example.com')).toBe(true)
        expect(siteRuleMatches('docs.example.com', 'docs.example.com')).toBe(true)
        expect(siteRuleMatches('localhost', 'localhost')).toBe(true)
        expect(siteRuleMatches('[::1]', '[::1]')).toBe(true)
    })

    it('does not match parents, siblings or hosts that merely share a suffix', () => {
        expect(siteRuleMatches('example.com', 'docs.example.com')).toBe(false)
        expect(siteRuleMatches('api.example.com', 'docs.example.com')).toBe(false)
        expect(siteRuleMatches('notexample.com', 'example.com')).toBe(false)
        expect(siteRuleMatches('example.com.evil.net', 'example.com')).toBe(false)
        expect(siteRuleMatches('example.co', 'example.com')).toBe(false)
    })
})

describe('isSiteExcluded', () => {
    const rules = ['example.com', 'localhost', '127.0.0.1']

    it('excludes http(s) pages whose host matches a rule, including subdomains and ports', () => {
        expect(isSiteExcluded('https://example.com/', rules)).toBe(true)
        expect(isSiteExcluded('https://www.example.com/path?q', rules)).toBe(true)
        expect(isSiteExcluded('http://a.b.example.com:8080/', rules)).toBe(true)
        expect(isSiteExcluded('http://localhost:3000/app', rules)).toBe(true)
        expect(isSiteExcluded('http://127.0.0.1:4173/pages/basic', rules)).toBe(true)
        expect(isSiteExcluded('https://EXAMPLE.com./', rules)).toBe(true)
    })

    it('does not exclude other hosts, other schemes, unparsable URLs or with no rules', () => {
        expect(isSiteExcluded('https://notexample.com/', rules)).toBe(false)
        expect(isSiteExcluded('https://example.org/', rules)).toBe(false)
        expect(isSiteExcluded('file:///home/user/example.com.html', rules)).toBe(false)
        expect(isSiteExcluded('chrome-extension://abc/options.html', ['abc'])).toBe(false)
        expect(isSiteExcluded('about:blank', rules)).toBe(false)
        expect(isSiteExcluded('not a url', rules)).toBe(false)
        expect(isSiteExcluded('', rules)).toBe(false)
        expect(isSiteExcluded('https://example.com/', [])).toBe(false)
    })
})
