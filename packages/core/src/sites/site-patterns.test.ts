import { defaultSitesSettings, sitePatternSchema, type SiteOverride } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { displaySitePattern } from './display-site-pattern'
import { MAX_SITE_PATTERN_LENGTH, normalizeSitePattern, resolveSiteOverrides, resolveSitePolicy, sitePatternMatches } from './site-patterns'

describe('site patterns', () => {
    it.each([
        ['  HTTPS://Docs.Example.COM:8443/docs/../api?q=x#z  ', 'docs.example.com/api'],
        ['*.example.com/docs/*', 'example.com/docs/*'],
        ['https://*.example.com/docs/*', 'example.com/docs/*'],
        ['example.com/', 'example.com'], ['localhost:3000/docs', 'localhost/docs'],
        ['http://[::1]:8000/docs', '[::1]/docs'],
        ['https://例子.测试/中文', 'xn--fsqu00a.xn--0zwm56d/%E4%B8%AD%E6%96%87'],
    ])('canonicalises %s without dropping its path', (input, rule) => {
        expect(normalizeSitePattern(input)).toEqual({ ok: true, rule })
        expect(sitePatternSchema.safeParse(rule).success).toBe(true)
        expect(normalizeSitePattern(rule)).toEqual({ ok: true, rule })
    })

    it('rejects malformed, credential-bearing and overlong input', () => {
        expect(normalizeSitePattern('  ')).toEqual({ ok: false, reason: 'empty' })
        for (const input of ['/docs', 'example.com\\docs', 'https://a:b@example.com/docs', 'example.com/one two', 'a.*.example.com', 'file://example.com/docs', 'https://', 'https:///example.com', 'example.com/' + 'a'.repeat(MAX_SITE_PATTERN_LENGTH)]) {
            expect(normalizeSitePattern(input).ok, input).toBe(false)
        }
    })

    it.each([
        ['https://docs.example.com/docs', 'example.com/docs', true],
        ['https://example.com/docs/api?q=x#z', 'example.com/docs', true],
        ['https://example.com/docsmith', 'example.com/docs', false],
        ['https://example.com/DOCS', 'example.com/docs', false],
        ['https://example.com/docs', 'example.com/docs/*', false],
        ['https://example.com/docs/', 'example.com/docs/*', true],
        ['https://example.com/docs/api/client', 'example.com/docs/*', true],
        ['https://github.com/owner/project/pulls', 'github.com/*/pulls', true],
        ['https://github.com/owner/pulls/1', 'github.com/*/pulls', false],
        ['https://example.com/*ba', 'example.com/*a', true],
        ['https://example.com/a%2Fb', 'example.com/a', false],
        ['https://example.com/a%2Fb', 'example.com/a%2Fb', true],
        ['http://[::1]:8000/docs/x', '[::1]/docs', true],
        ['https://example.com.evil/docs', 'example.com/docs', false],
        ['https://notexample.com/docs', 'example.com/docs', false],
        ['file:///example.com/docs', 'example.com/docs', false],
        ['not a url', 'example.com', false],
    ])('matches %s against %s: %s', (url, rule, result) => {
        expect(sitePatternMatches(url, rule)).toBe(result)
    })

    it('resolves fields independently by host, path, then entry order', () => {
        const overrides: SiteOverride[] = [
            { pattern: 'example.com', targetLanguage: 'ja', inputControls: false, autoOpen: true },
            { pattern: 'docs.example.com', sourceLanguage: 'en', actionId: 'polish' },
            { pattern: 'docs.example.com/api', actionId: 'analyze', inputControls: true, autoOpen: false },
            { pattern: 'docs.example.com/a*', targetLanguage: 'fr' },
            { pattern: 'docs.example.com/*pi', sourceLanguage: 'de' },
        ]
        expect(resolveSiteOverrides('https://docs.example.com/api', overrides)).toEqual({ sourceLanguage: 'de', targetLanguage: 'fr', actionId: 'analyze', inputControls: true, autoOpen: false })
        expect(resolveSiteOverrides('https://docs.example.com/guide', overrides)).toEqual({ sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'polish', inputControls: false, autoOpen: true })
        expect(resolveSiteOverrides('https://other.example/', overrides)).toEqual({})
        expect(resolveSiteOverrides('chrome://settings', overrides)).toEqual({})
        const tie: SiteOverride[] = [{ pattern: 'example.com/a*', targetLanguage: 'fr' }, { pattern: 'example.com/*b', targetLanguage: 'de' }]
        expect(resolveSiteOverrides('https://example.com/ab', tie).targetLanguage).toBe('fr')
        expect(overrides[0]?.pattern).toBe('example.com')
    })

    it('takes provider and model from the same entry, never one from each', () => {
        const overrides: SiteOverride[] = [
            { pattern: 'example.com', model: { providerId: 'a', modelId: 'shared' }, targetLanguage: 'ja' },
            { pattern: 'docs.example.com', model: { providerId: 'b', modelId: 'large' } },
            { pattern: 'docs.example.com/api', targetLanguage: 'fr' },
        ]
        expect(resolveSiteOverrides('https://docs.example.com/api', overrides)).toEqual({ model: { providerId: 'b', modelId: 'large' }, targetLanguage: 'fr' })
        expect(resolveSiteOverrides('https://example.com/', overrides)).toEqual({ model: { providerId: 'a', modelId: 'shared' }, targetLanguage: 'ja' })
        expect(resolveSiteOverrides('https://other.example/', overrides)).toEqual({})
    })

    it('applies pause, exclusion, then inclusion; preferences cannot enable a page', () => {
        const base = defaultSitesSettings()
        const allowed = { ...base, mode: 'include' as const, included: ['example.com/docs'], excluded: ['example.com/docs/edit'], overrides: [{ pattern: 'example.com', inputControls: false }] }
        const on = { inputControls: true, autoOpen: false }
        expect(resolveSitePolicy('https://example.com/docs/a', base, on)).toEqual({ enabled: true, inputControls: true, autoOpen: false })
        expect(resolveSitePolicy('https://example.com/docs/a', allowed, on)).toEqual({ enabled: true, inputControls: false, autoOpen: false })
        expect(resolveSitePolicy('https://example.com/docs/edit/1', allowed, on).enabled).toBe(false)
        expect(resolveSitePolicy('https://example.com/other', allowed, on).enabled).toBe(false)
        expect(resolveSitePolicy('https://example.com/docs/a', { ...allowed, paused: true }, on).enabled).toBe(false)
        expect(resolveSitePolicy('https://example.com/', { ...base, mode: 'include' }, on).enabled).toBe(false)
        expect(resolveSitePolicy('file:///docs', base, on).enabled).toBe(false)
    })

    it('resolves translate on selection from the global switch and site preferences, and only on enabled pages', () => {
        const base = defaultSitesSettings()
        const sites = { ...base, overrides: [{ pattern: 'example.com', autoOpen: true }, { pattern: 'code.example.com', autoOpen: false }, { pattern: 'code.example.com/blog', inputControls: false }] }
        const off = { inputControls: true, autoOpen: false }
        const global = { inputControls: true, autoOpen: true }
        expect(resolveSitePolicy('https://other.example/', sites, off)).toMatchObject({ enabled: true, autoOpen: false })
        expect(resolveSitePolicy('https://other.example/', sites, global)).toMatchObject({ enabled: true, autoOpen: true })
        // A site turns it on under a global off, and a more specific site turns it off again.
        expect(resolveSitePolicy('https://www.example.com/a', sites, off)).toMatchObject({ autoOpen: true })
        expect(resolveSitePolicy('https://code.example.com/a', sites, global)).toMatchObject({ autoOpen: false })
        // Fields inherit independently: the path entry only changes text controls, the host entry still decides auto-open.
        expect(resolveSitePolicy('https://code.example.com/blog/post', sites, global)).toEqual({ enabled: true, inputControls: false, autoOpen: false })
        // Paused, excluded or outside the allowed list: the page is off, so nothing opens on its own.
        expect(resolveSitePolicy('https://www.example.com/a', { ...sites, paused: true }, global)).toEqual({ enabled: false, inputControls: true, autoOpen: false })
        expect(resolveSitePolicy('https://www.example.com/a', { ...sites, excluded: ['example.com'] }, global)).toMatchObject({ enabled: false, autoOpen: false })
        expect(resolveSitePolicy('https://www.example.com/a', { ...sites, mode: 'include' }, global)).toMatchObject({ enabled: false, autoOpen: false })
        expect(resolveSitePolicy('chrome://settings', sites, global)).toMatchObject({ enabled: false, autoOpen: false })
    })
})

describe('displaySitePattern', () => {
    it('decodes verified IDN labels and retains ASCII path spelling', () => {
        expect(displaySitePattern('xn--fsqu00a.xn--0zwm56d/docs/*')).toBe('例子.测试/docs/*')
        expect(displaySitePattern('xn--bcher-kva.example')).toBe('bücher.example')
        expect(displaySitePattern('xn--e28h.example')).toBe('😀.example')
        expect(displaySitePattern('example.com')).toBe('example.com')
    })
    it('retains invalid encodings, controls and overlong inputs without throwing', () => {
        for (const value of ['xn--', 'xn--!.example', 'xn--' + 'z'.repeat(80), 'xn--a.example', 'xn--' + 'z'.repeat(1_024)]) expect(displaySitePattern(value)).toBe(value)
    })
})

describe('per-field theme inheritance', () => {
    const overrides: SiteOverride[] = [
        { pattern: 'example.com', theme: 'dark', targetLanguage: 'ja', inputControls: false, autoOpen: true },
        { pattern: 'docs.example.com', theme: 'light', sourceLanguage: 'en', actionId: 'polish' },
        { pattern: 'docs.example.com/system', theme: 'system', targetLanguage: 'fr', autoOpen: false },
        { pattern: 'docs.example.com/system/article', sourceLanguage: 'de' },
    ]
    it.each([
        ['https://www.example.com/', 'dark', 'ja', undefined],
        ['https://docs.example.com/guide', 'light', 'ja', 'en'],
        ['https://docs.example.com/system/article?mode=dark#light', 'system', 'fr', 'de'],
        ['https://docs.example.com:8443/system', 'system', 'fr', 'en'],
        ['https://docs.example.com/SYSTEM', 'light', 'ja', 'en'],
        ['https://other.example/', undefined, undefined, undefined],
        ['file:///example.com/system', undefined, undefined, undefined],
    ])('resolves %s independently of language and switches', (url, theme, targetLanguage, sourceLanguage) => {
        const before = structuredClone(overrides)
        expect(resolveSiteOverrides(url, overrides)).toMatchObject({ ...(theme === undefined ? {} : { theme }), ...(targetLanguage ? { targetLanguage } : {}), ...(sourceLanguage ? { sourceLanguage } : {}) })
        expect(resolveSiteOverrides(url, overrides).theme).toBe(theme)
        expect(overrides).toEqual(before)
    })
    it('deleting a path theme resumes inheritance without dropping the path language or a false switch', () => {
        const next = structuredClone(overrides)
        delete next[2]!.theme
        expect(resolveSiteOverrides('https://docs.example.com/system/article', next)).toEqual({ theme: 'light', sourceLanguage: 'de', targetLanguage: 'fr', actionId: 'polish', inputControls: false, autoOpen: false })
        expect(resolveSiteOverrides('https://docs.example.com/system/article', overrides).theme).toBe('system')
        expect(resolveSiteOverrides('https://docs.example.com/system/article', next.filter(item => item.pattern !== 'docs.example.com/system')).theme).toBe('light')
    })
    it('keeps stable specificity ties, including an earlier omitted theme and an explicit system value', () => {
        const tie: SiteOverride[] = [{ pattern: 'example.com/a*', sourceLanguage: 'en' }, { pattern: 'example.com/*b', theme: 'system' }, { pattern: 'example.com/*b*', theme: 'dark' }]
        expect(resolveSiteOverrides('https://example.com/ab', tie)).toEqual({ sourceLanguage: 'en', theme: 'system' })
        expect(resolveSiteOverrides('https://example.com/ab', [...tie].reverse()).theme).toBe('dark')
        expect(tie.map(item => item.pattern)).toEqual(['example.com/a*', 'example.com/*b', 'example.com/*b*'])
    })
    it('uses the same IDN, subdomain, encoded-path and port semantics as every other site field', () => {
        const sites: SiteOverride[] = [{ pattern: 'xn--fsqu00a.xn--0zwm56d', theme: 'light' }, { pattern: 'xn--fsqu00a.xn--0zwm56d/a%2Fb', theme: 'system' }]
        expect(resolveSiteOverrides('https://例子.测试:8443/a%2Fb?q=x#y', sites).theme).toBe('system')
        expect(resolveSiteOverrides('https://docs.例子.测试/a/b', sites).theme).toBe('light')
        expect(resolveSiteOverrides('https://例子.测试.evil/a%2Fb', sites)).toEqual({})
    })
    it('cannot enable an excluded, paused or unmatched allowed-list page', () => {
        const defaults = { inputControls: true, autoOpen: false }
        const base = { ...defaultSitesSettings(), overrides }
        for (const sites of [{ ...base, paused: true }, { ...base, excluded: ['example.com'] }, { ...base, mode: 'include' as const }]) {
            expect(resolveSitePolicy('https://docs.example.com/system/article', sites, defaults)).toEqual({ enabled: false, inputControls: false, autoOpen: false })
            expect(resolveSiteOverrides('https://docs.example.com/system/article', sites.overrides).theme).toBe('system')
        }
    })
})
