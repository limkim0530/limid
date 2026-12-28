import { defaultSitesSettings, type SiteOverride } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { resolveFrameSiteOverrides, resolveFrameSitePolicy } from './frame-site-policy'
import { resolveSiteOverrides, resolveSitePolicy } from './site-patterns'

const urls = ['https://reader.example/book', 'https://embed.example/article', 'https://leaf.example/edit']
const defaults = { inputControls: true, autoOpen: true }
const overrides: SiteOverride[] = [
    { pattern: 'reader.example', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'polish', inputControls: false, autoOpen: true, theme: 'dark' },
    { pattern: 'embed.example/article', targetLanguage: 'fr', autoOpen: false, theme: 'system' },
    { pattern: 'leaf.example', sourceLanguage: 'auto', inputControls: true },
]

describe('frame site policy', () => {
    it.each(urls)('preserves the single-page contract for %s', url => {
        const sites = { ...defaultSitesSettings(), overrides }
        expect(resolveFrameSitePolicy([url], sites, defaults)).toEqual(resolveSitePolicy(url, sites, defaults))
        expect(resolveFrameSiteOverrides([url], overrides)).toEqual(resolveSiteOverrides(url, overrides))
    })
    it('inherits each defined field without losing false, auto or system', () => {
        expect(resolveFrameSiteOverrides(urls, overrides)).toEqual({ sourceLanguage: 'auto', targetLanguage: 'fr', actionId: 'polish', inputControls: true, autoOpen: false, theme: 'system' })
        expect(resolveFrameSitePolicy(urls, { ...defaultSitesSettings(), overrides }, defaults)).toEqual({ enabled: true, inputControls: true, autoOpen: false })
    })
    it.each(urls.map(url => new URL(url).hostname))('does not let a child override exclusion of %s', excluded => {
        expect(resolveFrameSitePolicy(urls, { ...defaultSitesSettings(), overrides, excluded: [excluded], included: ['leaf.example'] }, defaults)).toMatchObject({ enabled: false, autoOpen: false })
    })
    it('uses the nearest document that names a model, as one pair', () => {
        const outer = { providerId: 'a', modelId: 'outer' }, inner = { providerId: 'b', modelId: 'inner' }
        const rules: SiteOverride[] = [{ pattern: 'reader.example', model: outer }, { pattern: 'leaf.example', targetLanguage: 'fr' }]
        expect(resolveFrameSiteOverrides(urls, rules)).toEqual({ model: outer, targetLanguage: 'fr' })
        expect(resolveFrameSiteOverrides(urls, [...rules, { pattern: 'embed.example', model: inner }])).toEqual({ model: inner, targetLanguage: 'fr' })
    })
    it('requires every address in allow-list mode and applies pause globally', () => {
        const sites = { ...defaultSitesSettings(), mode: 'include' as const, included: ['reader.example', 'embed.example', 'leaf.example'] }
        expect(resolveFrameSitePolicy(urls, sites, defaults).enabled).toBe(true)
        expect(resolveFrameSitePolicy(urls, { ...sites, included: ['reader.example'] }, defaults).enabled).toBe(false)
        expect(resolveFrameSitePolicy(urls, { ...sites, paused: true }, defaults).enabled).toBe(false)
        expect(resolveFrameSitePolicy([], sites, defaults)).toEqual({ enabled: false, inputControls: true, autoOpen: false })
    })
    it('keeps per-document specificity and tie order before nearer-document inheritance', () => {
        const rules: SiteOverride[] = [
            { pattern: 'reader.example/book', targetLanguage: 'de', theme: 'dark' },
            { pattern: 'reader.example/book', targetLanguage: 'en' },
            { pattern: 'embed.example', sourceLanguage: 'ja' },
            { pattern: 'leaf.example', targetLanguage: 'fr' },
        ]
        expect(resolveFrameSiteOverrides(urls.slice(0, 2), rules)).toEqual({ targetLanguage: 'de', sourceLanguage: 'ja', theme: 'dark' })
        expect(resolveFrameSiteOverrides(urls, rules).targetLanguage).toBe('fr')
    })
    it('ignores a deleted nearer action and retains the valid ancestor action', () => {
        expect(resolveFrameSiteOverrides(urls, [...overrides, { pattern: 'leaf.example', actionId: 'deleted' }], ['translate', 'polish']).actionId).toBe('polish')
        expect(resolveFrameSiteOverrides(urls, overrides, ['translate']).actionId).toBeUndefined()
    })
})
