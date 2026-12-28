import { CONSENT_STORAGE_KEY } from '@limid/contracts/consent'
import { describe, expect, it, vi } from 'vitest'
import { FakePort, fakeStorageArea, memorySettings, TEST_SETTINGS, TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import { createConsent } from './consent'
import { handleTranslationPort } from './translation-port-handler'

const RECORD = { version: 1, acceptedAt: 5 }
const options = { id: 'ext', url: 'chrome-extension://ext/options.html' }
const panel = { id: 'ext', url: 'chrome-extension://ext/sidepanel.html' }
const agree = { version: 1, type: 'consent.set', payload: { accepted: true } }
const withdraw = { version: 1, type: 'consent.set', payload: { accepted: false } }

function setup(stored?: unknown) {
    const area = fakeStorageArea(stored === undefined ? {} : { [CONSENT_STORAGE_KEY]: stored })
    /** Like the browser's: settles only when the request is aborted. */
    const fetch = vi.fn((_input: string | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const signal = init!.signal!
        const abort = (): void => { reject(signal.reason as Error) }
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort)
    }))
    const consent = createConsent({ extensionId: 'ext', area, fetch, now: () => 7 })
    const changes: boolean[] = []
    consent.subscribe((accepted) => changes.push(accepted))
    return { area, fetch, consent, changes }
}

describe('createConsent', () => {
    it.each([['no record', undefined], ['a damaged record', { version: 1 }], ['a record of another version', { ...RECORD, version: 2 }]])('sends nothing with %s', async (_name, stored) => {
        const { consent, fetch } = setup(stored)
        await expect(consent.fetch('https://provider.example/')).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'consent-required' })
        expect(fetch).not.toHaveBeenCalled()
        expect(await consent.accepted()).toBe(false)
    })

    it('sends nothing when the record cannot be read', async () => {
        const { area, consent, fetch } = setup(RECORD)
        area.get = () => Promise.reject(new Error('disk'))
        await expect(consent.fetch('https://provider.example/')).rejects.toMatchObject({ reason: 'consent-required' })
        expect(fetch).not.toHaveBeenCalled()
    })

    it('passes a request on unchanged, still stopped by its own signal', async () => {
        const { consent, fetch } = setup(RECORD)
        const own = new AbortController()
        const reply = consent.fetch('https://provider.example/', { method: 'POST', body: 'text', signal: own.signal })
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
        expect(fetch).toHaveBeenCalledWith('https://provider.example/', { method: 'POST', body: 'text', signal: expect.any(AbortSignal) as AbortSignal })
        const reason = new Error('timeout')
        own.abort(reason)
        await expect(reply).rejects.toBe(reason)
    })

    it('ends every running request on a withdrawal, and sends again after a new agreement', async () => {
        const { area, consent, fetch, changes } = setup(RECORD)
        const replies = [consent.fetch('https://provider.example/1'), consent.fetch('https://provider.example/2', { signal: new AbortController().signal })]
        const ended = Promise.all(replies.map((reply) => expect(reply).rejects.toMatchObject({ name: 'AbortError' })))
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
        expect(await consent.handle(withdraw, options)).toEqual({ version: 1, type: 'consent.state', payload: { accepted: false } })
        await ended
        expect(area.data).toEqual({})
        expect(await consent.handle(agree, options)).toEqual({ version: 1, type: 'consent.state', payload: { accepted: true } })
        expect(area.data).toEqual({ [CONSENT_STORAGE_KEY]: { version: 1, acceptedAt: 7 } })
        expect(changes).toEqual([false, true])
        void consent.fetch('https://provider.example/3').catch(() => undefined)
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
        expect(fetch.mock.lastCall![1]!.signal!.aborted).toBe(false)
    })

    it('ends a request that was still being checked when the user withdrew', async () => {
        const { area, consent, fetch } = setup(RECORD)
        let answer!: () => void
        area.get = () => new Promise((resolve) => { answer = () => resolve({ [CONSENT_STORAGE_KEY]: RECORD }) })
        const reply = consent.fetch('https://provider.example/')
        await area.remove(CONSENT_STORAGE_KEY)
        answer()
        await expect(reply).rejects.toMatchObject({ name: 'AbortError' })
        expect(fetch.mock.lastCall![1]!.signal!.aborted).toBe(true)
    })

    it('answers the settings page and the side panel only', async () => {
        const { area, consent } = setup()
        for (const sender of [{ id: 'ext', url: 'https://example.com/', tab: { id: 1 } }, { id: 'ext', url: 'chrome-extension://ext/region-capture.html' }, { id: 'other', url: options.url }]) expect(consent.handle(agree, sender)).toBeUndefined()
        expect(consent.handle({ ...agree, extra: true }, options)).toBeUndefined()
        expect(area.data).toEqual({})
        expect(await consent.handle({ version: 1, type: 'consent.get' }, panel)).toMatchObject({ payload: { accepted: false } })
        expect(await consent.handle(agree, panel)).toMatchObject({ payload: { accepted: true } })
    })

    it('says why a translation was refused, and cancels one that is running', async () => {
        const start = { version: 1, type: 'translation.start', requestId: 'r1', payload: { text: 'Hello', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } }
        for (const stored of [undefined, RECORD]) {
            const { consent, fetch } = setup(stored), port = new FakePort()
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch: consent.fetch })
            port.receive(start)
            if (stored) {
                await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
                await consent.handle(withdraw, options)
            }
            expect(await port.waitForTerminal('r1')).toMatchObject(stored ? { type: 'translation.cancelled' } : { type: 'translation.failed', payload: { error: { reason: 'consent-required' } } })
        }
    })

    it('ignores other changes in the same storage', async () => {
        const { area, consent, fetch, changes } = setup(RECORD)
        void consent.fetch('https://provider.example/').catch(() => undefined)
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
        await area.set({ settings: {} })
        expect(changes).toEqual([])
        expect(fetch.mock.lastCall![1]!.signal!.aborted).toBe(false)
    })
})
