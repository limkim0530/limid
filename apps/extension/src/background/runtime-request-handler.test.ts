import { contentSender, fakeFrameContext } from '../test-utils/frames'
import { describe, expect, it, vi } from 'vitest'
import { fakeStorageArea, memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import { createChromeSettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { parseRuntimeResponse } from '../platform/chrome/runtime/page-settings-parser'
import { createRuntimeRequestHandler } from './runtime-request-handler'
import type { MessageSenderInfo } from './management-handler'

function handler(overrides: Partial<Parameters<typeof createRuntimeRequestHandler>[0]> = {}) {
    const opened: number[] = []
    const h = createRuntimeRequestHandler({ frames: fakeFrameContext(), extensionId: 'ext',
        settings: memorySettings(TEST_SETTINGS),
        openOptionsPage: () => {
            opened.push(1)
            return Promise.resolve()
        },
        ...overrides,
    })
    // Tests with no explicit sender exercise the actual trusted Options surface.
    return { h: { handle: (raw: unknown, sender: MessageSenderInfo = { id: 'ext', url: 'chrome-extension://ext/options.html' }) => h.handle(raw, sender) }, opened }
}

describe('createRuntimeRequestHandler', () => {
    it('constructs parser-compatible global/page projections, ok and safe Settings errors', async () => {
        const { h } = handler({ extensionId: 'ext' })
        for (const request of [{ version: 1, type: 'settings.projection.get' }, { version: 1, type: 'options.open' }]) {
            const reply = await h.handle(request, contentSender('https://example.com/'))
            expect(parseRuntimeResponse(reply)).toEqual(reply)
            expect(parseRuntimeResponse(reply)).not.toBe(reply)
        }
        const broken = handler({ settings: createChromeSettingsRepository(fakeStorageArea({ settings: null })) })
        const error = await broken.h.handle({ version: 1, type: 'settings.projection.get' })
        expect(parseRuntimeResponse(error)).toEqual(error)
        expect(parseRuntimeResponse(error)).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'settings-unreadable' } } })
    })
    it('rejects actual null and incomplete stored Settings instead of projecting defaults or credentials', async () => {
        const { history: _history, ...missingHistory } = TEST_SETTINGS
        const { included: _included, ...missingIncluded } = TEST_SETTINGS.sites
        for (const raw of [null, missingHistory, { ...TEST_SETTINGS, sites: missingIncluded }]) {
            const area = fakeStorageArea({ settings: structuredClone(raw) })
            const { h } = handler({ settings: createChromeSettingsRepository(area) })
            const response = await h.handle({ version: 1, type: 'settings.projection.get' })
            expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'settings-unreadable' } } })
            expect(JSON.stringify(response)).not.toContain('sk-test-secret')
            expect(area.data.settings).toEqual(raw)
        }
    })

    it('ignores messages that are not v1 runtime requests', () => {
        const { h } = handler()
        expect(h.handle({ type: 'something-else' })).toBeUndefined()
        expect(h.handle(null)).toBeUndefined()
        expect(h.handle({ version: 1, type: 'storage.read' })).toBeUndefined()
    })

    it('returns a redacted settings projection', async () => {
        const { h } = handler()
        const response = await h.handle({ version: 1, type: 'settings.projection.get' })
        expect(response).toEqual({
            version: 1,
            type: 'settings.projection',
            payload: {
                version: 1, revision: 0,
                actions: TEST_SETTINGS.actions.map(({ id, name }) => ({ id, name })), hasDefaultProvider: true,
                defaultProviderName: 'Test Provider',
                defaultProviderId: 'p1',
                defaultModelId: 'gpt-4o-mini',
                translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
                speech: { rate: 1, voices: [] },
                rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
            },
        })
        expect(JSON.stringify(response)).not.toContain('sk-test-secret')
        expect(JSON.stringify(response)).not.toContain('api.example.com')
    })

    it('opens the options page', async () => {
        const { h, opened } = handler()
        expect(await h.handle({ version: 1, type: 'options.open' })).toEqual({ version: 1, type: 'ok' })
        expect(opened.length).toBe(1)
    })

    it('projects only this authenticated page’s defaults and ignores supplied URLs', async () => {
        const settings = { ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, overrides: [
            { pattern: 'docs.example.com', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'analyze' },
            { pattern: 'private.example', targetLanguage: 'fr', actionId: 'polish' },
        ] } }
        const { h } = handler({ extensionId: 'ext', settings: memorySettings(settings) })
        const request = { version: 1, type: 'settings.projection.get', url: 'https://private.example' }
        const response = await h.handle(request, contentSender('https://docs.example.com/api'))
        expect(response).toMatchObject({ payload: { translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' }, pageAction: { id: 'analyze', name: 'Analyze' } } })
        for (const secret of ['private.example', 'docs.example.com', 'sk-test-secret', 'api.example.com', 'overrides', 'paused']) expect(JSON.stringify(response)).not.toContain(secret)
        for (const sender of [{ id: 'other', url: 'https://docs.example.com', tab: { windowId: 1 } }, { id: 'ext', url: 'chrome-extension://ext/sidepanel.html' }, { id: 'ext', url: 'https://docs.example.com' }]) {
            const global = await h.handle(request, sender)
            if (sender.url.startsWith('chrome-extension://')) {
                expect(global).toMatchObject({ payload: { translation: TEST_SETTINGS.translation } })
                expect(global).not.toHaveProperty('payload.pageAction')
            } else expect(global).toBeUndefined()
        }
    })

    it('uses a bounded SPA pathname on the authenticated sender origin for translation defaults', async () => {
        const settings = { ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com/docs', targetLanguage: 'ja' }] } }
        const current = handler({ extensionId: 'ext', settings: memorySettings(settings), frames: fakeFrameContext(['https://example.com/docs/api']) }).h
        const response = await current.handle({ version: 1, type: 'settings.projection.get', payload: { path: '/docs/api' } }, contentSender('https://example.com/original'))
        expect(response).toMatchObject({ payload: { translation: { targetLanguage: 'ja' } } })
    })

    it('no longer answers runtime permission requests', () => {
        const { h } = handler()
        expect(h.handle({ version: 1, type: 'permission.request', payload: { providerId: 'p1' } })).toBeUndefined()
    })

    describe('area recognition senders', () => {
        const panel = { id: 'ext', url: 'chrome-extension://ext/sidepanel.html' }
        const overlay = { id: 'ext', url: 'chrome-extension://ext/region-capture.html#s1', tab: { id: 4, windowId: 2 } }
        const snapshot = { text: 'Hello', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }
        const requests = [
            { version: 1, type: 'region-capture.start', payload: { windowId: 2 } },
            { version: 1, type: 'region-capture.claim', payload: { session: 's1' } },
            { version: 1, type: 'region-capture.handoff', payload: { snapshot, openPanel: true } },
        ]
        const setup = () => {
            const regionCapture = {
                start: vi.fn(async () => ({ version: 1 as const, type: 'ok' as const })),
                claim: vi.fn(async () => ({ version: 1 as const, type: 'ok' as const })),
                handoff: vi.fn(async () => ({ version: 1 as const, type: 'ok' as const })),
            }
            return { regionCapture, h: handler({ regionCapture }).h }
        }

        it('routes start only from the side panel, and claim / handoff only from the overlay with its own tab', async () => {
            const { h, regionCapture } = setup()
            expect(await h.handle(requests[0], panel)).toEqual({ version: 1, type: 'ok' })
            expect(regionCapture.start).toHaveBeenCalledWith(2)
            expect(await h.handle(requests[1], overlay)).toEqual({ version: 1, type: 'ok' })
            expect(regionCapture.claim).toHaveBeenCalledWith('s1', 4)
            const pending = h.handle(requests[2], overlay)
            // Synchronous: the overlay's click still counts as a user gesture when the panel opens.
            expect(regionCapture.handoff).toHaveBeenCalledWith(snapshot, 2, true)
            expect(await pending).toEqual({ version: 1, type: 'ok' })
        })

        it.each([
            ['options', { id: 'ext', url: 'chrome-extension://ext/options.html' }],
            ['a content script', contentSender('https://example.com/')],
            ['an overlay without a tab', { id: 'ext', url: 'chrome-extension://ext/region-capture.html' }],
            ['another extension', { id: 'other', url: 'chrome-extension://other/region-capture.html', tab: { id: 4, windowId: 2 } }],
        ] as const)('ignores every area request from %s', (_name, sender) => {
            const { h, regionCapture } = setup()
            for (const request of requests) expect(h.handle(request, sender)).toBeUndefined()
            expect(regionCapture.start).not.toHaveBeenCalled()
            expect(regionCapture.claim).not.toHaveBeenCalled()
            expect(regionCapture.handoff).not.toHaveBeenCalled()
        })

        it('keeps the panel and the overlay to their own request', () => {
            const { h, regionCapture } = setup()
            expect(h.handle(requests[0], overlay)).toBeUndefined()
            expect(h.handle(requests[1], panel)).toBeUndefined()
            expect(h.handle(requests[2], panel)).toBeUndefined()
            expect(regionCapture.start).not.toHaveBeenCalled()
            expect(regionCapture.claim).not.toHaveBeenCalled()
        })

        it('gives the overlay the preferences of the page its tab shows', async () => {
            const model = { providerId: 'p1', modelId: 'removed' }
            const settings = { ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com/docs', targetLanguage: 'ja', model }] } }
            const { h } = handler({ settings: memorySettings(settings) })
            const read = (url?: string) => h.handle({ version: 1, type: 'settings.projection.get' }, { ...overlay, tab: { ...overlay.tab, ...(url ? { url } : {}) } })
            expect(await read('https://example.com/docs/page?q=1#part')).toMatchObject({ payload: { translation: { targetLanguage: 'ja' }, defaultModelId: 'removed', pageModel: 'missing' } })
            for (const url of ['https://example.com/', 'https://other.example/docs', undefined]) {
                const global = await read(url)
                expect(global).toMatchObject({ payload: { translation: TEST_SETTINGS.translation, defaultModelId: 'gpt-4o-mini' } })
                expect(global).not.toHaveProperty('payload.pageModel')
            }
        })

        it('turns a failed capture into a public error', async () => {
            const regionCapture = { start: vi.fn(async () => { throw new Error('raw failure') }), claim: vi.fn(), handoff: vi.fn() }
            const { h } = handler({ regionCapture })
            const failed = await h.handle(requests[0], panel)
            expect(failed).toMatchObject({ type: 'error', payload: { error: { code: 'UNKNOWN' } } })
            expect(JSON.stringify(failed)).not.toContain('raw failure')
        })
    })
})
