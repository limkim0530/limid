import { MAX_QUICK_CARD_OFFSET, QUICK_CARD_LAYOUTS, QUICK_CARD_PLACEMENTS, type RuntimeRequestV1, type SettingsProjectionV1 } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { CARD_LAYOUTS, CARD_PLACEMENTS, createRuntimeRequestClient, failOpenSitePolicy, type RuntimeRequestClient } from './runtime-request-client'

function client(reply: unknown) {
    const sent: RuntimeRequestV1[] = []
    return { sent, runtime: createRuntimeRequestClient((message) => { sent.push(message); return Promise.resolve(reply) }) }
}

const policy = (payload: Record<string, unknown>) => ({ version: 1, type: 'site-policy', payload })

describe('runtime request client page policy', () => {
    it('mirrors the contract enums it cannot import by value', () => {
        expect(CARD_LAYOUTS).toEqual(QUICK_CARD_LAYOUTS)
        expect(CARD_PLACEMENTS).toEqual(QUICK_CARD_PLACEMENTS)
    })

    it('reads a complete policy as sent', async () => {
        const card = { layout: 'compact', startPinned: true, placement: 'remembered', position: { x: { edge: 'right', offset: 24 }, y: { edge: 'bottom', offset: 0 } } }
        const { runtime, sent } = client(policy({ enabled: true, theme: 'dark', locale: 'zh-CN', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, inputControls: false, autoOpen: true, highlight: true, card }))
        expect(await runtime.getSitePolicy('/docs')).toEqual({ enabled: true, theme: 'dark', locale: 'zh-CN', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, inputControls: false, autoOpen: true, highlight: true, card })
        expect(sent).toEqual([{ version: 1, type: 'site-policy.get', payload: { path: '/docs' } }])
    })

    it('rejects incomplete and invalid current policies instead of filling success fields', async () => {
        const { runtime } = client(policy({ enabled: false }))
        await expect(runtime.getSitePolicy()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        const odd = client(policy({ enabled: true, theme: 'neon', locale: 'fr', appearance: { fontSize: 'default', density: 'comfortable', accentColor: null }, inputControls: 'yes', autoOpen: 'yes', highlight: 'yes', card: { layout: 'mini', startPinned: 1, placement: 'corner', position: { x: { edge: 'right', offset: 4 } } } }))
        await expect(odd.runtime.getSitePolicy()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        for (const position of [{ x: { edge: 'top', offset: 0 }, y: { edge: 'top', offset: 0 } }, { x: { edge: 'left', offset: -1 }, y: { edge: 'top', offset: 0 } }, { x: { edge: 'left', offset: 0.5 }, y: { edge: 'top', offset: 0 } }, 'corner', null]) {
            const { runtime: next } = client(policy({ ...failOpenSitePolicy(), card: { layout: 'standard', startPinned: false, placement: 'remembered', position } }))
            await expect(next.getSitePolicy()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        }
    })

    it('rejects an explicitly present position above the contract maximum', async () => {
        const position = { x: { edge: 'left', offset: 10001 }, y: { edge: 'top', offset: 0 } }
        await expect(client(policy({ ...failOpenSitePolicy(), card: { layout: 'standard', startPinned: false, placement: 'selection', position } })).runtime.getSitePolicy()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
    })

    it('rejects an incomplete one-shot projection before returning settings', async () => {
        await expect(client({ version: 1, type: 'settings.projection', payload: {} }).runtime.getSettingsProjection()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
    })

    it('returns a new projection whitelist instead of unknown nested fields', async () => {
        const payload = { version: 1, revision: 0, actions: [], hasDefaultProvider: false, apiKey: 'synthetic-extra', translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'en', baseUrl: 'synthetic-extra' }, speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }
        const result = await client({ version: 1, type: 'settings.projection', payload }).runtime.getSettingsProjection()
        expect(result).not.toHaveProperty('apiKey')
        expect(result.translation).not.toHaveProperty('baseUrl')
        expect(result).not.toBe(payload)
        expect(result.translation).not.toBe(payload.translation)
    })

    it('still refuses a reply without the verdict', async () => {
        await expect(client(policy({ theme: 'dark' })).runtime.getSitePolicy()).rejects.toThrow()
        await expect(client({ version: 1, type: 'ok' }).runtime.getSitePolicy()).rejects.toThrow()
    })

    it('reports the card position and expects a plain acknowledgement', async () => {
        const position = { x: { edge: 'left' as const, offset: 0 }, y: { edge: 'top' as const, offset: MAX_QUICK_CARD_OFFSET } }
        const ok = client({ version: 1, type: 'ok' })
        await ok.runtime.setCardPosition(position)
        expect(ok.sent).toEqual([{ version: 1, type: 'quick-card.position.set', payload: position }])
        await expect(client(undefined).runtime.setCardPosition(position)).rejects.toThrow()
        await expect(client({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', message: 'x', retryable: true } } }).runtime.setCardPosition(position)).rejects.toMatchObject({ error: { code: 'STORAGE_FAILED' } })
    })
})

const projection: SettingsProjectionV1 = { version: 1, revision: 0, actions: [], hasDefaultProvider: false, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'en' }, speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }
const position = { x: { edge: 'left' as const, offset: 0 }, y: { edge: 'top' as const, offset: MAX_QUICK_CARD_OFFSET } }
const successes = [
    { version: 1, type: 'settings.projection', payload: projection },
    { version: 1, type: 'site-policy', payload: failOpenSitePolicy() },
    { version: 1, type: 'ok' },
]
interface Method {
    name: string
    invoke(runtime: RuntimeRequestClient): Promise<unknown>
    request: RuntimeRequestV1
    success: string
    result: unknown
}
const methods: Method[] = [
    { name: 'projection', invoke: (runtime) => runtime.getSettingsProjection('/docs'), request: { version: 1, type: 'settings.projection.get', payload: { path: '/docs' } }, success: 'settings.projection', result: projection },
    { name: 'policy', invoke: (runtime) => runtime.getSitePolicy('/docs'), request: { version: 1, type: 'site-policy.get', payload: { path: '/docs' } }, success: 'site-policy', result: failOpenSitePolicy() },
    { name: 'regionCapture', invoke: (runtime) => runtime.startRegionCapture(3), request: { version: 1, type: 'region-capture.start', payload: { windowId: 3 } }, success: 'ok', result: undefined },
    { name: 'openOptions', invoke: (runtime) => runtime.openOptions(), request: { version: 1, type: 'options.open' }, success: 'ok', result: undefined },
    { name: 'position', invoke: (runtime) => runtime.setCardPosition(position), request: { version: 1, type: 'quick-card.position.set', payload: position }, success: 'ok', result: undefined },
]

describe('runtime request complete response and single-send behavior', () => {
    it.each(methods)('$name sends synchronously once and accepts only its complete success type', async (method) => {
        const reply = successes.find((response) => response.type === method.success)
        const { runtime, sent } = client(reply)
        const pending = method.invoke(runtime)
        expect(sent).toEqual([method.request])
        expect(await pending).toEqual(method.result)
        expect(sent).toEqual([method.request])
        for (const other of successes.filter((response) => response.type !== method.success)) {
            const wrong = client(other)
            await expect(method.invoke(wrong.runtime)).rejects.toMatchObject({ error: { code: 'UNKNOWN', retryable: true, reason: 'invalid-response' } })
            expect(wrong.sent).toEqual([method.request])
        }
    })

    it.each(methods)('$name preserves the original transport rejection and synchronous throw without retry', async (method) => {
        for (const synchronous of [false, true]) {
            const error = new Error('transport failed')
            let calls = 0
            const runtime = createRuntimeRequestClient(() => { calls += 1; if (synchronous) throw error; return Promise.reject(error) })
            await expect(method.invoke(runtime)).rejects.toBe(error)
            expect(calls).toBe(1)
        }
    })

    it.each(methods)('$name rejects malformed errors safely and preserves only allowed valid error fields', async (method) => {
        for (const raw of [{ version: 1, type: 'error' }, { version: 1, type: 'error', payload: { error: null } }, { version: 1, type: 'error', payload: { error: { code: 'OTHER', message: 'synthetic-extra', retryable: true } } }, { version: 1, type: 'error', payload: { error: { code: 'UNKNOWN', message: 'synthetic-extra', retryable: 'yes' } } }]) {
            await expect(method.invoke(client(raw).runtime)).rejects.toMatchObject({ name: 'RequestError', error: { code: 'UNKNOWN', message: 'The extension returned an unexpected response.', reason: 'invalid-response' } })
        }
        const raw = { version: 1, type: 'error', payload: { error: { code: 'RATE_LIMITED', message: '', retryable: false, retryAfter: 0, status: 429, requiredOrigin: 'removed-field', reason: 'rate-limited', apiKey: 'extra-only' } } }
        await expect(method.invoke(client(raw).runtime)).rejects.toMatchObject({ error: { code: 'RATE_LIMITED', message: '', retryable: false, retryAfter: 0, status: 429, reason: 'rate-limited' } })
        await expect(method.invoke(client(raw).runtime)).rejects.not.toHaveProperty('error.requiredOrigin')
        await expect(method.invoke(client(raw).runtime)).rejects.not.toHaveProperty('error.apiKey')
    })

    it('retains omitted request options and accepts the complete manual-only fail-open policy', async () => {
        const get = client({ version: 1, type: 'settings.projection', payload: projection })
        await get.runtime.getSettingsProjection()
        expect(get.sent).toEqual([{ version: 1, type: 'settings.projection.get' }])
        const page = client({ version: 1, type: 'site-policy', payload: failOpenSitePolicy() })
        expect(await page.runtime.getSitePolicy()).toEqual(failOpenSitePolicy())
        expect(page.sent).toEqual([{ version: 1, type: 'site-policy.get' }])
    })
})
