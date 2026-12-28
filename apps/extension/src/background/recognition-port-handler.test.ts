import type { Settings } from '@limid/contracts'
import { recognitionStartSchema, recognitionWorkerMessageSchema, type RecognitionWorkerMessage } from '@limid/contracts/recognition'
import { toPublicError } from '@limid/core'
import { resolveCapabilities } from '@limid/model-capabilities'
import type { FetchLike } from '@limid/provider-clients'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memorySettings, packagedCatalogs, sseFrames, streamResponse, TEST_CATALOG, TEST_SETTINGS } from '../test-utils/fakes'
import { KEEP_ALIVE_INTERVAL_MS } from './activity-fetch'
import { createChatGateway } from './create-chat-gateway'
import { handleRecognitionPort, type RecognitionPortDeps } from './recognition-port-handler'
import { resolveProvider } from './resolve-provider'

const provider = TEST_SETTINGS.providers[0]!
const target = { providerId: provider.id, modelId: provider.defaultModelId }
const SETTINGS: Settings = { ...TEST_SETTINGS, ocr: { language: 'zh-Hans+en', model: target } }
const start = { version: 1, type: 'recognition.start', payload: { ...target, image: { mimeType: 'image/png', data: 'AAAA' } } }

/** Resolves on the terminal message; nothing here waits for time to pass. */
function openPort() {
    const listeners = { message: [] as ((raw: unknown) => void)[], disconnect: [] as (() => void)[] }
    const posted: RecognitionWorkerMessage[] = []
    let settle: (message: RecognitionWorkerMessage) => void = () => undefined
    const answer = new Promise<RecognitionWorkerMessage>((resolve) => { settle = resolve })
    return {
        port: {
            postMessage(message: RecognitionWorkerMessage) { posted.push(recognitionWorkerMessageSchema.parse(message)); settle(message) },
            disconnect: vi.fn(),
            onMessage: { addListener: (callback: (raw: unknown) => void) => { listeners.message.push(callback) } },
            onDisconnect: { addListener: (callback: () => void) => { listeners.disconnect.push(callback) } },
        },
        posted, answer,
        send: (raw: unknown) => { for (const listener of listeners.message) listener(raw) },
        drop: () => { for (const listener of listeners.disconnect) listener() },
    }
}

/** A provider that never answers; `requested` resolves with the signal once the request is out. */
function silentProvider() {
    let arrived: (signal: AbortSignal) => void = () => undefined
    const requested = new Promise<AbortSignal>((resolve) => { arrived = resolve })
    const fetch: FetchLike = (_input, init) => new Promise((_resolve, reject) => {
        const signal = init!.signal!
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        arrived(signal)
    })
    return { fetch, requested }
}

const deps = (fetch: FetchLike, overrides: Partial<RecognitionPortDeps> = {}): RecognitionPortDeps => ({
    parse: (raw) => recognitionStartSchema.safeParse(raw).data?.payload,
    settings: memorySettings(SETTINGS), catalogs: packagedCatalogs,
    resolveProvider, resolveCapabilities, createChatGateway, toPublicError, fetch, keepAlive: vi.fn(), ...overrides,
})
const answering = (...deltas: string[]) => vi.fn<FetchLike>(() => Promise.resolve(streamResponse(sseFrames(deltas))))

async function recognise(fetch: FetchLike, overrides?: Partial<RecognitionPortDeps>, message: unknown = start) {
    const opened = openPort()
    handleRecognitionPort(opened.port, deps(fetch, overrides))
    opened.send(message)
    const answer = await opened.answer
    expect(opened.posted).toHaveLength(1)
    return answer
}

describe('handleRecognitionPort', () => {
    it('sends the picture once to the chosen model and returns the whole text', async () => {
        const fetch = answering('第一', '行\n第二行 ')
        expect(await recognise(fetch)).toEqual({ version: 1, type: 'recognition.completed', payload: { text: '第一行\n第二行' } })
        expect(fetch).toHaveBeenCalledTimes(1)
        const [url, init] = fetch.mock.calls[0]!
        expect(String(url)).toBe('https://api.example.com/v1/chat/completions')
        const body = JSON.parse(init?.body as string) as { model: string; messages: { role: string; content: unknown }[] }
        expect(body.model).toBe(target.modelId)
        expect(body.messages.map((item) => item.role)).toEqual(['system', 'user'])
        expect(body.messages[1]?.content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'text', text: 'Transcribe the text in this image.' }])
    })

    it('reports a picture without text as empty', async () => {
        expect(await recognise(answering('[NO_', 'TEXT]'))).toEqual({ version: 1, type: 'recognition.completed', payload: { text: '' } })
        expect(await recognise(answering())).toEqual({ version: 1, type: 'recognition.completed', payload: { text: '' } })
    })

    it('says when the provider stopped at its output limit', async () => {
        const frames = [{ choices: [{ index: 0, delta: { content: 'part' }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }]
        const chunks = [...frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`), 'data: [DONE]\n\n'].map((text) => new TextEncoder().encode(text))
        expect(await recognise(() => Promise.resolve(streamResponse(chunks)))).toMatchObject({ payload: { text: 'part', truncated: true } })
    })

    it('uses the model’s own parameters and the refreshed catalog, like a translation', async () => {
        const model = { id: 'glm-5.3', generationPreferences: { reasoning: { mode: 'effort' as const, value: 'max' } } }
        const settings: Settings = { ...SETTINGS, providers: [{ ...provider, models: [model], defaultModelId: model.id }], ocr: { ...SETTINGS.ocr, model: { providerId: provider.id, modelId: model.id } } }
        const fetch = answering('ok')
        await recognise(fetch, { settings: memorySettings(settings), catalogs: () => Promise.resolve({ refreshed: TEST_CATALOG }) }, { ...start, payload: { ...start.payload, modelId: model.id } })
        expect(JSON.parse(fetch.mock.calls[0]![1]?.body as string)).toMatchObject({ model: 'glm-5.3', reasoning_effort: 'max' })
    })

    it('never sends to a receiver the page did not show', async () => {
        const other = { ...provider, id: 'other', name: 'Other' }
        const providers = [provider, other]
        for (const ocr of [{ language: 'en' as const }, { ...SETTINGS.ocr, model: { ...target, providerId: 'other' } }, { ...SETTINGS.ocr, model: { ...target, modelId: 'another' } }]) {
            const fetch = answering('x')
            expect(await recognise(fetch, { settings: memorySettings({ ...SETTINGS, providers, ocr }) })).toMatchObject({ type: 'recognition.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'recognition-model-changed' } } })
            expect(fetch).not.toHaveBeenCalled()
        }
    })

    it('stops when the chosen provider or model was deleted, or has no key', async () => {
        const fetch = answering('x')
        const without = (providers: Settings['providers']): Settings => {
            const { defaultProviderId, ...rest } = SETTINGS
            return { ...rest, providers, ...(providers.length > 0 && defaultProviderId ? { defaultProviderId } : {}), actions: SETTINGS.actions.map((action) => ({ ...action, overrides: [] })) }
        }
        const models = [{ ...provider.models[0]!, id: 'kept' }]
        for (const settings of [without([]), without([{ ...provider, models, defaultModelId: 'kept' }])]) {
            expect(await recognise(fetch, { settings: memorySettings(settings) })).toMatchObject({ payload: { error: { code: 'CONFIG_INVALID', reason: 'recognition-model-gone' } } })
        }
        expect(await recognise(fetch, { settings: memorySettings(without([{ ...provider, dialect: 'standard', apiKey: '' }])) })).toMatchObject({ payload: { error: { reason: 'api-key-missing' } } })
        expect(fetch).not.toHaveBeenCalled()
    })

    it('refuses malformed and oversized messages without a request', async () => {
        const fetch = answering('x')
        for (const message of [null, {}, { ...start, payload: target }, { ...start, payload: { ...start.payload, image: { mimeType: 'image/png', data: 'A'.repeat(5_000_004) } } }]) {
            expect(await recognise(fetch, {}, message)).toMatchObject({ payload: { error: { reason: 'request-invalid' } } })
        }
        expect(fetch).not.toHaveBeenCalled()
    })

    it('explains refusals of the picture itself and keeps every other reason', async () => {
        const refuse = (status: number, body: unknown = { error: { message: 'no' } }, headers: Record<string, string> = {}): FetchLike => () =>
            Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } }))
        expect(await recognise(refuse(400))).toMatchObject({ payload: { error: { reason: 'image-rejected', status: 400 } } })
        expect(await recognise(refuse(413))).toMatchObject({ payload: { error: { reason: 'image-too-large', status: 413 } } })
        expect(await recognise(refuse(401))).toMatchObject({ payload: { error: { code: 'AUTH_INVALID' } } })
        expect(await recognise(refuse(429, {}, { 'retry-after': '7' }))).toMatchObject({ payload: { error: { code: 'RATE_LIMITED', retryAfter: 7 } } })
        expect(await recognise(() => Promise.reject(new TypeError('offline')))).toMatchObject({ payload: { error: { code: 'NETWORK_FAILED' } } })
        expect(await recognise(() => Promise.resolve(streamResponse(sseFrames(['half'], { finish: false, done: false }))))).toMatchObject({ payload: { error: { code: 'STREAM_INTERRUPTED' } } })
    })

    it('takes one picture per port', async () => {
        const fetch = answering('one'), opened = openPort()
        handleRecognitionPort(opened.port, deps(fetch))
        opened.send(start)
        opened.send(start)
        await opened.answer
        opened.send(start)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(opened.posted).toHaveLength(1)
    })

    it('aborts the request when the page disconnects and stays silent', async () => {
        const { fetch, requested } = silentProvider(), opened = openPort(), log = vi.fn()
        handleRecognitionPort(opened.port, deps(fetch, { log }))
        opened.send(start)
        const signal = await requested
        expect(signal.aborted).toBe(false)
        opened.drop()
        expect(signal.aborted).toBe(true)
        await new Promise((resolve) => { setImmediate(resolve) })
        expect(opened.posted).toEqual([])
        expect(log).not.toHaveBeenCalled()
    })

    it('records a failure once, without the picture', async () => {
        const log = vi.fn()
        await recognise(() => Promise.resolve(new Response('AAAA', { status: 401 })), { log })
        expect(log).toHaveBeenCalledOnce()
        expect(log.mock.lastCall?.[0]).toMatchObject({ event: 'recognition.failed', error: { code: 'AUTH_INVALID', status: 401 } })
        expect(JSON.stringify(log.mock.calls)).not.toContain('AAAA')
    })

    it('does not send anything when the page disconnected while settings were loading', async () => {
        const fetch = answering('x'), opened = openPort()
        let release: (settings: Settings) => void = () => undefined
        const settings = { load: () => new Promise<Settings>((resolve) => { release = resolve }) }
        const catalogs = vi.fn(() => Promise.resolve({}))
        handleRecognitionPort(opened.port, deps(fetch, { settings, catalogs }))
        opened.send(start)
        opened.drop()
        release(SETTINGS)
        await vi.waitFor(() => expect(catalogs).toHaveBeenCalled())
        await Promise.resolve()
        expect(fetch).not.toHaveBeenCalled()
    })

    describe('waiting', () => {
        beforeEach(() => { vi.useFakeTimers() })
        afterEach(() => { vi.useRealTimers() })

        it('gives up after a silent minute, keeps the worker awake until then and cleans up', async () => {
            const { fetch, requested } = silentProvider(), opened = openPort(), keepAlive = vi.fn()
            handleRecognitionPort(opened.port, deps(fetch, { keepAlive }))
            opened.send(start)
            const signal = await requested
            await vi.advanceTimersByTimeAsync(59_999)
            expect(opened.posted).toEqual([])
            expect(keepAlive).toHaveBeenCalledTimes(Math.floor(59_999 / KEEP_ALIVE_INTERVAL_MS))
            await vi.advanceTimersByTimeAsync(1)
            expect(opened.posted).toMatchObject([{ type: 'recognition.failed', payload: { error: { code: 'REQUEST_TIMEOUT', reason: 'timeout-idle' } } }])
            expect(signal.aborted).toBe(true)
            expect(vi.getTimerCount()).toBe(0)
        })

        it('waits as long as the model’s own setting allows, and never longer than the total limit', async () => {
            const patient: Settings = { ...SETTINGS, providers: [{ ...provider, models: provider.models.map((model) => ({ ...model, idleTimeoutSeconds: 300 as const })) }] }
            const { fetch, requested } = silentProvider(), opened = openPort()
            handleRecognitionPort(opened.port, deps(fetch, { settings: memorySettings(patient) }))
            opened.send(start)
            await requested
            await vi.advanceTimersByTimeAsync(299_999)
            expect(opened.posted).toEqual([])
            await vi.advanceTimersByTimeAsync(1)
            expect(opened.posted).toMatchObject([{ payload: { error: { reason: 'timeout-idle' } } }])

            const second = silentProvider(), limited = openPort()
            handleRecognitionPort(limited.port, deps(second.fetch, { settings: memorySettings(patient), maxDurationMs: 100_000 }))
            limited.send(start)
            await second.requested
            await vi.advanceTimersByTimeAsync(100_000)
            expect(limited.posted).toMatchObject([{ payload: { error: { reason: 'timeout-total' } } }])
        })
    })
})
