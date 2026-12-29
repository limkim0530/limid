import { contentSender, fakeFrameContext } from '../test-utils/frames'
import { runtimeResponseV1Schema, type AppearancePreferences, type QuickCardPosition, type QuickCardSettings, type SiteOverride, type Theme, type UiLanguage } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { fakeStorageArea, memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import { createChromeSettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { parseRuntimeResponse } from '../platform/chrome/runtime/page-settings-parser'
import type { DiagnosticEvent } from './diagnostics'
import { createSitePolicyHandler, pagePolicyChanged, pageUrlForPath, projectPageSettings, siteRulesChanged } from './site-policy-handler'

const request = { version: 1, type: 'site-policy.get' }
const content = (url: string) => contentSender(url)
const DEFAULT_CARD = { layout: 'standard', startPinned: false, placement: 'selection' }
const DEFAULT_REPLY = { version: 1, type: 'site-policy', payload: { enabled: true, theme: 'system', locale: 'en', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, inputControls: true, autoOpen: false, highlight: false, card: DEFAULT_CARD } }
const CORNER: QuickCardPosition = { x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 16 } }

interface SetupOptions {
    currentUrls?: Record<string, string>
    accepted?: boolean
    failLoad?: boolean; theme?: Theme; language?: UiLanguage; uiLanguage?: string; inputControls?: boolean; autoOpen?: boolean
    appearance?: AppearancePreferences
    overrides?: SiteOverride[]; highlight?: boolean; quickCard?: QuickCardSettings; position?: QuickCardPosition | 'unreadable'
}

function setup(excluded: string[] = [], options: SetupOptions = {}) {
    const events: DiagnosticEvent[] = []
    const repository = memorySettings({
        ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, excluded, overrides: options.overrides ?? [] },
        appearance: { theme: options.theme ?? 'system', language: options.language ?? 'auto', ...(options.appearance ?? { fontSize: 'default', density: 'comfortable', accentColor: null }) },
        selection: { inputControls: options.inputControls ?? true, autoOpen: options.autoOpen ?? false },
        vocabulary: { ...TEST_SETTINGS.vocabulary, highlight: options.highlight ?? false },
        ...(options.quickCard ? { quickCard: options.quickCard } : {}),
    })
    const settings = options.failLoad ? { load: () => Promise.reject(new Error('https://secret.example/should-not-leak')) } : repository
    const position = { load: () => options.position === 'unreadable' ? Promise.reject(new Error('storage')) : Promise.resolve(options.position) }
    const handler = createSitePolicyHandler({ frames: fakeFrameContext(undefined, new Map(Object.entries(options.currentUrls ?? {}))), extensionId: 'ext', settings, position, accepted: async () => options.accepted ?? true, uiLanguage: () => options.uiLanguage ?? 'en-US', log: (event) => events.push(event) })
    return { handler, events }
}

async function enabled(handler: ReturnType<typeof createSitePolicyHandler>, sender: Parameters<typeof handler>[1]): Promise<boolean> {
    const reply = await handler(request, sender)
    if (reply?.type !== 'site-policy') throw new Error('expected a site-policy reply, got ' + JSON.stringify(reply))
    return reply.payload.enabled
}

describe('createSitePolicyHandler', () => {
    it('turns every page off, with nothing about the settings, until the user has agreed to where their data goes', async () => {
        for (const options of [{}, { failLoad: true }]) {
            const { handler } = setup([], { accepted: false, autoOpen: true, highlight: true, theme: 'dark', position: CORNER, ...options })
            expect(await handler(request, content('https://example.com/'))).toEqual({ ...DEFAULT_REPLY, payload: { ...DEFAULT_REPLY.payload, enabled: false } })
        }
    })

    it('returns only the effective page theme while appearance, locale and translation projections keep their original scope', async () => {
        const overrides: SiteOverride[] = [{ pattern: 'example.com', theme: 'light', targetLanguage: 'ja' }, { pattern: 'example.com/system', theme: 'system', inputControls: false }, { pattern: 'example.com/system/article', sourceLanguage: 'en' }]
        const appearance: AppearancePreferences = { fontSize: 'large', density: 'compact', accentColor: '#ffffff', cardOpacity: 76 }
        const { handler } = setup([], { theme: 'dark', language: 'zh-CN', appearance, overrides })
        for (const [url, theme] of [['https://example.com/', 'light'], ['https://example.com/system/article?q=dark#x', 'system'], ['https://other.example/', 'dark']] as const) {
            const reply = await handler(request, content(url))
            expect(reply).toMatchObject({ payload: { enabled: true, theme, locale: 'zh-CN', appearance } })
            expect(runtimeResponseV1Schema.parse(reply)).toEqual(parseRuntimeResponse(reply))
            if (reply?.type !== 'site-policy') throw new Error('missing policy')
            expect(Object.keys(reply.payload).sort()).toEqual(['appearance', 'autoOpen', 'card', 'enabled', 'highlight', 'inputControls', 'locale', 'theme'])
        }
        const settings = { ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, overrides } }
        const projection = projectPageSettings(settings, 'https://example.com/system/article')
        expect(projection.translation).toEqual({ sourceLanguage: 'en', targetLanguage: 'ja', autoTargets: TEST_SETTINGS.translation.autoTargets })
        expect(projection).not.toHaveProperty('theme')
        expect(projection).not.toHaveProperty('sites')
        expect(projection).not.toHaveProperty('appearance')
    })
    it('projects the model a site names, and marks one that was deleted instead of falling back', () => {
        const withModel = (providerId: string, modelId: string, patch: Partial<typeof TEST_SETTINGS> = {}) => ({
            ...TEST_SETTINGS, ...patch,
            providers: [...TEST_SETTINGS.providers, { ...TEST_SETTINGS.providers[0]!, id: 'p2', name: 'Second Provider', defaultModelId: 'other', models: [{ id: 'other' }, { id: 'large' }].map(model => ({ ...TEST_SETTINGS.providers[0]!.models[0]!, ...model })) }],
            sites: { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', model: { providerId, modelId } }] },
        })
        const page = 'https://example.com/article', other = 'https://other.example/'
        const chosen = withModel('p2', 'large')
        expect(projectPageSettings(chosen, page)).toMatchObject({ hasDefaultProvider: true, defaultProviderId: 'p2', defaultProviderName: 'Second Provider', defaultModelId: 'large', pageModel: 'set' })
        const elsewhere = projectPageSettings(chosen, other)
        expect(elsewhere).toMatchObject({ defaultProviderId: 'p1', defaultModelId: 'gpt-4o-mini' })
        expect(elsewhere).not.toHaveProperty('pageModel')
        for (const [providerId, modelId, name] of [['p2', 'removed', 'Second Provider'], ['gone', 'large', undefined]] as const) {
            const projection = projectPageSettings(withModel(providerId, modelId), page)
            expect(projection).toMatchObject({ defaultProviderId: providerId, defaultModelId: modelId, pageModel: 'missing' })
            expect(projection.defaultProviderName).toBe(name)
        }
        // A site may name a model although no global default is set.
        const { defaultProviderId: _default, ...withoutDefault } = chosen
        expect(projectPageSettings(withoutDefault, page)).toMatchObject({ hasDefaultProvider: true, defaultProviderId: 'p2', pageModel: 'set' })
        expect(projectPageSettings(withoutDefault, other).hasDefaultProvider).toBe(false)
    })
    it('uses the trusted SPA origin, keeps closed pages closed and falls back only after a field removal', async () => {
        const overrides: SiteOverride[] = [{ pattern: 'example.com', theme: 'light' }, { pattern: 'example.com/private', theme: 'system' }]
        const { handler } = setup(['example.com/private'], { theme: 'dark', overrides, currentUrls: { 'https://example.com/original': 'https://example.com/private/article' } })
        expect(await handler({ ...request, payload: { path: '/private/article' } }, content('https://example.com/original'))).toMatchObject({ payload: { enabled: false, theme: 'system' } })
        expect(await handler({ ...request, payload: { path: 'https://example.com/private' } }, content('https://other.example/original'))).toMatchObject({ payload: { enabled: true, theme: 'dark' } })
        const withoutTheme = structuredClone(overrides)
        delete withoutTheme[1]!.theme
        const inherited = setup([], { theme: 'dark', overrides: withoutTheme }).handler
        expect(await inherited({ ...request, payload: { path: '/private/article' } }, content('https://example.com/original'))).toMatchObject({ payload: { theme: 'light' } })
        expect(await setup([], { theme: 'dark', overrides: [{ pattern: 'example.com/private' }] }).handler(request, content('https://example.com/private'))).toMatchObject({ payload: { theme: 'dark' } })
    })
    it('constructs complete parser-compatible normal policies, manual fallbacks and legal omitted positions', async () => {
        for (const options of [{}, { failLoad: true }, { position: 'unreadable' as const }, { theme: 'dark' as const, language: 'zh-CN' as const, appearance: { fontSize: 'large' as const, density: 'compact' as const, accentColor: '#aa00ff' }, autoOpen: true, position: CORNER, quickCard: { layout: 'compact' as const, startPinned: true, placement: 'remembered' as const } }]) {
            const { handler } = setup([], options)
            const response = await handler(request, content('https://example.com/'))
            const parsed = parseRuntimeResponse(response)
            expect(runtimeResponseV1Schema.parse(response)).toEqual(parsed)
            expect(parsed).toEqual(response)
            expect(parsed).not.toBe(response)
            if (options.failLoad) expect(parsed).toEqual(DEFAULT_REPLY)
            if (options.position === 'unreadable') expect(parsed).not.toHaveProperty('payload.card.position')
        }
    })
    it('uses SPA paths without allowing a different origin or full URL from the message', async () => {
        const { handler } = setup(['example.com/private'], { currentUrls: { 'https://example.com/original': 'https://example.com/private/editor' } })
        expect(await handler({ ...request, payload: { path: '/private/editor' } }, content('https://example.com/original'))).toMatchObject({ payload: { enabled: false } })
        expect(await handler({ ...request, payload: { path: '//example.com/private' } }, content('https://allowed.example/original'))).toMatchObject({ payload: { enabled: true } })
        expect(await handler({ ...request, payload: { path: 'https://example.com/private' } }, content('https://allowed.example/original'))).toMatchObject({ payload: { enabled: true } })
        for (const path of ['not/a/path', '/bad?query', '/bad#hash', '/bad\\slash', '/bad\nline']) expect(pageUrlForPath('https://example.com/original', path)).toBe('https://example.com/original')
        expect(pageUrlForPath('https://example.com/original', '/valid')).toBe('https://example.com/valid')
        expect(pageUrlForPath('https://example.com/original', '//other.example/x')).toBe('https://example.com//other.example/x')
        expect(pageUrlForPath('https://example.com/original', '/' + 'a'.repeat(4096))).toBe('https://example.com/original')
    })
    it('ignores other messages and shapes', () => {
        const { handler } = setup()
        expect(handler({ version: 1, type: 'settings.projection.get' }, content('https://example.com/'))).toBeUndefined()
        expect(handler({ version: 1, type: 'quick-card.position.set', payload: CORNER }, content('https://example.com/'))).toBeUndefined()
        expect(handler({ version: 2, type: 'site-policy.get' }, content('https://example.com/'))).toBeUndefined()
        expect(handler('site-policy.get', content('https://example.com/'))).toBeUndefined()
        expect(handler(null, content('https://example.com/'))).toBeUndefined()
    })

    it('answers only content scripts on http(s) pages of this extension', () => {
        const { handler } = setup()
        expect(handler(request, { id: 'other', url: 'https://example.com/', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request, { id: 'ext', url: 'chrome-extension://ext/options.html' })).toBeUndefined()
        expect(handler(request, { id: 'ext', url: 'chrome-extension://ext/sidepanel.html', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request, { id: 'ext', url: 'file:///home/user/page.html', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request, { id: 'ext', tab: { windowId: 1 } })).toBeUndefined()
        expect(handler(request, { id: 'ext', url: 'https://example.com/' })).toBeUndefined()
        expect(handler(request, content('https://example.com/'))).toBeInstanceOf(Promise)
    })

    it('enables every page when no site is excluded', async () => {
        const { handler } = setup()
        expect(await enabled(handler, content('https://example.com/'))).toBe(true)
        expect(await enabled(handler, content('http://127.0.0.1:4173/pages/basic'))).toBe(true)
    })

    it('disables excluded hosts and their subdomains, and nothing else', async () => {
        const { handler } = setup(['example.com', '127.0.0.1'])
        expect(await enabled(handler, content('https://example.com/'))).toBe(false)
        expect(await enabled(handler, content('https://docs.example.com/guide?x=1'))).toBe(false)
        expect(await enabled(handler, content('http://127.0.0.1:4173/pages/basic'))).toBe(false)
        expect(await enabled(handler, content('https://notexample.com/'))).toBe(true)
        expect(await enabled(handler, content('https://example.org/'))).toBe(true)
        expect(await enabled(handler, content('http://localhost:3000/'))).toBe(true)
    })

    it('decides from the sender URL only, never from the message', async () => {
        const { handler } = setup(['example.com'])
        const smuggled = { ...request, payload: { url: 'https://example.com/' }, url: 'https://example.com/' }
        expect(await enabled(handler, content('https://allowed.example.org/'))).toBe(true)
        const reply = await handler(smuggled, content('https://allowed.example.org/'))
        expect(reply).toEqual(DEFAULT_REPLY)
    })

    it('carries the theme with the verdict', async () => {
        const { handler } = setup(['example.com'], { theme: 'dark' })
        expect(await handler(request, content('https://example.com/'))).toEqual({ version: 1, type: 'site-policy', payload: { ...DEFAULT_REPLY.payload, enabled: false, theme: 'dark' } })
        expect(await handler(request, content('https://example.org/'))).toEqual({ version: 1, type: 'site-policy', payload: { ...DEFAULT_REPLY.payload, theme: 'dark' } })
    })

    it('resolves the interface language against the browser UI language so pages never see `auto`', async () => {
        const auto = setup([], { uiLanguage: 'zh-CN' })
        expect((await auto.handler(request, content('https://example.com/')))).toMatchObject({ payload: { locale: 'zh-CN' } })
        const traditional = setup([], { uiLanguage: 'zh-TW' })
        expect((await traditional.handler(request, content('https://example.com/')))).toMatchObject({ payload: { locale: 'en' } })
        const explicit = setup([], { language: 'zh-CN', uiLanguage: 'en-US' })
        expect((await explicit.handler(request, content('https://example.com/')))).toMatchObject({ payload: { locale: 'zh-CN' } })
        const english = setup([], { language: 'en', uiLanguage: 'zh-CN' })
        expect((await english.handler(request, content('https://example.com/')))).toMatchObject({ payload: { locale: 'en' } })
    })

    it('carries the text-control switch as one boolean and nothing else from the selection settings', async () => {
        const off = setup(['example.com'], { inputControls: false })
        expect(await off.handler(request, content('https://example.org/'))).toEqual({ version: 1, type: 'site-policy', payload: { ...DEFAULT_REPLY.payload, inputControls: false } })
        expect(await off.handler(request, content('https://example.com/'))).toEqual({ version: 1, type: 'site-policy', payload: { ...DEFAULT_REPLY.payload, enabled: false, inputControls: false } })
        const on = setup([], { inputControls: true })
        const reply = await on.handler(request, content('https://example.org/'))
        expect(reply).toEqual(DEFAULT_REPLY)
        expect(Object.keys((reply as { payload: object }).payload).sort()).toEqual(['appearance', 'autoOpen', 'card', 'enabled', 'highlight', 'inputControls', 'locale', 'theme'])
    })

    it('answers the effective translate-on-selection switch for this page only', async () => {
        const overrides: SiteOverride[] = [{ pattern: 'docs.example.com', autoOpen: true }, { pattern: 'code.example.com', autoOpen: false }]
        const off = setup(['private.example'], { overrides })
        expect(await off.handler(request, content('https://docs.example.com/a'))).toMatchObject({ payload: { autoOpen: true } })
        expect(await off.handler(request, content('https://other.example/'))).toMatchObject({ payload: { autoOpen: false } })
        const on = setup(['private.example'], { overrides, autoOpen: true })
        expect(await on.handler(request, content('https://other.example/'))).toMatchObject({ payload: { autoOpen: true } })
        expect(await on.handler(request, content('https://code.example.com/repo'))).toMatchObject({ payload: { autoOpen: false } })
        // Excluded pages are off, so nothing opens on its own there.
        expect(await on.handler(request, content('https://private.example/'))).toMatchObject({ payload: { enabled: false, autoOpen: false } })
        // The patterns themselves never leave the worker.
        const text = JSON.stringify(await on.handler(request, content('https://docs.example.com/a')))
        for (const pattern of ['docs.example.com', 'code.example.com', 'private.example']) expect(text).not.toContain(pattern)
    })

    it('carries the card preferences and the remembered position', async () => {
        const quickCard: QuickCardSettings = { layout: 'compact', startPinned: true, placement: 'remembered' }
        const { handler } = setup([], { quickCard, position: CORNER })
        expect(await handler(request, content('https://example.com/'))).toEqual({ version: 1, type: 'site-policy', payload: { ...DEFAULT_REPLY.payload, card: { ...quickCard, position: CORNER } } })
        // A position saved earlier stays available while cards open near the selection; nothing saved means no position.
        expect(await setup([], { position: CORNER }).handler(request, content('https://example.com/'))).toMatchObject({ payload: { card: { ...DEFAULT_CARD, position: CORNER } } })
        expect(await setup([], { quickCard }).handler(request, content('https://example.com/'))).toEqual({ version: 1, type: 'site-policy', payload: { ...DEFAULT_REPLY.payload, card: quickCard } })
    })

    it('answers without a position when it cannot be read, and logs only the error name', async () => {
        const { handler, events } = setup([], { quickCard: { layout: 'standard', startPinned: false, placement: 'remembered' }, position: 'unreadable' })
        expect(await handler(request, content('https://example.com/'))).toEqual({ version: 1, type: 'site-policy', payload: { ...DEFAULT_REPLY.payload, card: { ...DEFAULT_CARD, placement: 'remembered' } } })
        expect(events).toEqual([{ event: 'quick-card.position-unreadable', detail: 'Error' }])
    })

    it('fails open with every default when settings cannot be read, and logs without the URL', async () => {
        const { handler, events } = setup(['example.com'], { failLoad: true, position: CORNER })
        expect(await handler(request, content('https://example.com/'))).toEqual(DEFAULT_REPLY)
        expect(events).toEqual([{ event: 'site-policy.fallback', detail: 'Error' }])
        expect(JSON.stringify(events)).not.toContain('example')
    })

    it('uses the complete manual-only fallback for actual null or incomplete stored Settings', async () => {
        const { history: _history, ...missingHistory } = TEST_SETTINGS
        const { autoOpen: _autoOpen, ...missingAutoOpen } = TEST_SETTINGS.selection
        for (const raw of [null, missingHistory, { ...TEST_SETTINGS, selection: missingAutoOpen }]) {
            const area = fakeStorageArea({ settings: structuredClone(raw) })
            const log = [] as DiagnosticEvent[]
            const handler = createSitePolicyHandler({ frames: fakeFrameContext(), extensionId: 'ext', settings: createChromeSettingsRepository(area), position: { load: () => Promise.resolve(CORNER) }, accepted: async () => true, uiLanguage: () => 'en-US', log: event => log.push(event) })
            expect(await handler(request, content('https://secret.example/'))).toEqual(DEFAULT_REPLY)
            expect(area.data.settings).toEqual(raw)
            expect(log).toHaveLength(1)
            expect(log[0]).toMatchObject({ event: 'site-policy.fallback' })
            expect(JSON.stringify(log)).not.toContain('secret')
        }
    })
})

describe('pagePolicyChanged', () => {
    it('refreshes each visual value independently, without refreshing for unrelated display or speech settings', () => {
        for (const appearance of [
            { ...TEST_SETTINGS.appearance, fontSize: 'large' as const },
            { ...TEST_SETTINGS.appearance, density: 'compact' as const },
            { ...TEST_SETTINGS.appearance, accentColor: '#ffff00' }, { ...TEST_SETTINGS.appearance, cardOpacity: 70 },
        ]) {
            const next = { ...TEST_SETTINGS, appearance }
            expect(pagePolicyChanged(TEST_SETTINGS, next)).toBe(true)
            expect(pagePolicyChanged(next, TEST_SETTINGS)).toBe(true)
            expect(pagePolicyChanged(next, structuredClone(next))).toBe(false)
        }
        const unrelated = { ...TEST_SETTINGS, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, speech: { rate: 2, voices: [] } }
        expect(pagePolicyChanged(TEST_SETTINGS, unrelated)).toBe(false)
    })
    it('broadcasts mode, include, pause and preference changes, including field removals', () => {
        for (const sites of [
            { ...TEST_SETTINGS.sites, mode: 'include' as const },
            { ...TEST_SETTINGS.sites, included: ['example.com/docs'] },
            { ...TEST_SETTINGS.sites, paused: true },
            { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', inputControls: false }] },
            { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', autoOpen: true }] },
            { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', theme: 'system' as const }] },
            { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', theme: 'light' as const }] },
            { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', theme: 'dark' as const }] },
        ]) {
            expect(pagePolicyChanged(TEST_SETTINGS, { ...TEST_SETTINGS, sites })).toBe(true)
            expect(pagePolicyChanged({ ...TEST_SETTINGS, sites }, TEST_SETTINGS)).toBe(true)
        }
        expect(pagePolicyChanged(TEST_SETTINGS, { ...TEST_SETTINGS, sites: structuredClone(TEST_SETTINGS.sites) })).toBe(false)
    })
    it('reports rule, theme, language or text-control changes, and an unknown previous state', () => {
        const base = { sites: { ...TEST_SETTINGS.sites, excluded: ['a.example'] }, appearance: { theme: 'system' as const, language: 'auto' as const, fontSize: 'default' as const, density: 'comfortable' as const, accentColor: null }, selection: { inputControls: true, autoOpen: false }, quickCard: TEST_SETTINGS.quickCard, vocabulary: TEST_SETTINGS.vocabulary, translation: TEST_SETTINGS.translation }
        expect(pagePolicyChanged(undefined, base)).toBe(true)
        expect(pagePolicyChanged(base, base)).toBe(false)
        expect(pagePolicyChanged(base, { ...base, appearance: { theme: 'dark', language: 'auto', fontSize: 'default', density: 'comfortable', accentColor: null } })).toBe(true)
        expect(pagePolicyChanged(base, { ...base, appearance: { theme: 'system', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null } })).toBe(true)
        expect(pagePolicyChanged(base, { ...base, sites: { ...base.sites, excluded: [] } })).toBe(true)
        // The switch rides on the same refresh broadcast; an unchanged switch does not trigger one.
        expect(pagePolicyChanged(base, { ...base, selection: { inputControls: false, autoOpen: false } })).toBe(true)
        expect(pagePolicyChanged({ ...base, selection: { inputControls: false, autoOpen: false } }, { ...base, selection: { inputControls: false, autoOpen: false } })).toBe(false)
        expect(pagePolicyChanged({ ...base, appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }, { ...base, appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } })).toBe(false)
    })
    it('tells enabled pages to mark saved words only when the setting is on, and refreshes them when it matters', async () => {
        const page = content('https://example.com/')
        expect(await setup().handler(request, page)).toMatchObject({ payload: { highlight: false } })
        expect(await setup([], { highlight: true }).handler(request, page)).toMatchObject({ payload: { enabled: true, highlight: true } })
        expect(await setup([], { highlight: true, failLoad: true }).handler(request, page)).toMatchObject({ payload: { enabled: true, highlight: false } })

        const off = { ...TEST_SETTINGS, vocabulary: { ...TEST_SETTINGS.vocabulary, highlight: false } }
        const on = { ...off, vocabulary: { ...off.vocabulary, highlight: true } }
        const pair = { autoTargets: { first: 'en', second: 'de' } }
        expect(pagePolicyChanged(off, on)).toBe(true)
        expect(pagePolicyChanged(on, off)).toBe(true)
        expect(pagePolicyChanged(on, { ...on, translation: { ...on.translation, ...pair } })).toBe(true)
        expect(pagePolicyChanged(off, { ...off, translation: { ...off.translation, ...pair } })).toBe(false)
        expect(pagePolicyChanged(on, { ...on, vocabulary: { ...on.vocabulary, autoCollect: !on.vocabulary.autoCollect } })).toBe(false)
    })
    it('reports translate on selection and every card preference', () => {
        const base = { ...TEST_SETTINGS, selection: { inputControls: true, autoOpen: false }, quickCard: { layout: 'standard' as const, startPinned: false, placement: 'selection' as const } }
        expect(pagePolicyChanged(base, { ...base, selection: { inputControls: true, autoOpen: true } })).toBe(true)
        expect(pagePolicyChanged(base, { ...base, quickCard: { ...base.quickCard, layout: 'compact' } })).toBe(true)
        expect(pagePolicyChanged(base, { ...base, quickCard: { ...base.quickCard, startPinned: true } })).toBe(true)
        expect(pagePolicyChanged(base, { ...base, quickCard: { ...base.quickCard, placement: 'remembered' } })).toBe(true)
        expect(pagePolicyChanged(base, structuredClone(base))).toBe(false)
    })
})

describe('siteRulesChanged', () => {
    it('reports a change when the lists differ or the previous list is unknown', () => {
        expect(siteRulesChanged(undefined, [])).toBe(true)
        expect(siteRulesChanged([], [])).toBe(false)
        expect(siteRulesChanged(['a.example'], ['a.example'])).toBe(false)
        expect(siteRulesChanged([], ['a.example'])).toBe(true)
        expect(siteRulesChanged(['a.example'], [])).toBe(true)
        expect(siteRulesChanged(['a.example', 'b.example'], ['b.example', 'a.example'])).toBe(true)
    })
})
