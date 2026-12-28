import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import type { Settings } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import type { FetchLike } from '@limid/provider-clients'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakePort, fakeStorageArea, memoryHistory, memorySettings, memoryVocabulary, packagedCatalogs, sseFrames, streamResponse, TEST_CATALOG, TEST_PACKAGED_CATALOG, TEST_SETTINGS } from '../test-utils/fakes'
import { createChromeCatalogRepository } from '../platform/chrome/storage/chrome-catalog-repository'
import { KEEP_ALIVE_INTERVAL_MS } from './activity-fetch'
import type { DiagnosticEvent } from './diagnostics'
import { createModelCatalogs } from './model-catalogs'
import { handleTranslationPort } from './translation-port-handler'
import { notifyVocabularyChanged } from './vocabulary-handler'

afterEach(() => vi.useRealTimers())

const start = (requestId = 'r1', text = 'Hello') => ({
    version: 1,
    type: 'translation.start',
    requestId,
    payload: { text, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
})

function recordingFetch(respond: (init: RequestInit | undefined) => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetch: FetchLike = async (input, init) => {
        calls.push({ url: input.toString(), init })
        if (init?.signal?.aborted) {
            throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        }
        return respond(init)
    }
    return { fetch, calls }
}

describe('handleTranslationPort', () => {
    it('happy path: started, deltas, completed with usage', async () => {
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['你', '好'], { usage: true })))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })

        port.receive(start())
        const terminal = await port.waitForTerminal('r1')

        expect(port.posted.map((m) => m.type)).toEqual(['translation.started', 'translation.resolved', 'translation.delta', 'translation.delta', 'translation.completed'])
        expect(terminal).toEqual({
            version: 1,
            type: 'translation.completed',
            requestId: 'r1',
            payload: { text: '你好', usage: { inputTokens: 5, outputTokens: 2 } },
        })
        expect(calls[0]?.url).toBe('https://api.example.com/v1/chat/completions')
        const headers = calls[0]?.init?.headers as Record<string, string>
        expect(headers.Authorization).toBe('Bearer sk-test-secret')
        // Nothing posted to the client contains the key.
        expect(JSON.stringify(port.posted)).not.toContain('sk-test-secret')
    })

    describe('connection test', () => {
        const candidate = { ...structuredClone(TEST_SETTINGS.providers[0]!), id: 'unsaved', baseUrl: 'https://draft.example.com/v1', apiKey: 'sk-draft', models: [{ id: 'gpt-4o', generationPreferences: { reasoning: { mode: 'provider-default' as const }, temperature: 0.3 } }], defaultModelId: 'gpt-4o' }
        const testMessage = { version: 1, type: 'translation.test', requestId: 't1', payload: { provider: candidate } }

        it('uses only the provider from the Options page and stores nothing', async () => {
            const port = new FakePort()
            const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['Hello'])))
            const settings = memorySettings(TEST_SETTINGS), history = memoryHistory(), vocabulary = memoryVocabulary()
            const load = vi.spyOn(settings, 'load'), save = vi.spyOn(settings, 'save'), record = vi.spyOn(history, 'record'), collect = vi.spyOn(vocabulary, 'collect'), touch = vi.spyOn(vocabulary, 'touch')
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings, catalogs: packagedCatalogs, fetch, history, vocabulary, historySurface: undefined, allowConnectionTest: true })
            port.receive(testMessage)
            expect(await port.waitForTerminal('t1')).toMatchObject({ type: 'translation.completed' })
            expect(calls).toHaveLength(1)
            expect(calls[0]!.url).toBe('https://draft.example.com/v1/chat/completions')
            expect((calls[0]!.init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-draft')
            expect(JSON.parse(calls[0]!.init?.body as string)).toMatchObject({ model: 'gpt-4o', temperature: 0.3 })
            expect(JSON.stringify(port.posted)).not.toContain('sk-draft')
            for (const used of [load, save, record, collect, touch]) expect(used).not.toHaveBeenCalled()
        })

        it.each(['workbench', 'quick', undefined] as const)('refuses the %s surface without a request', async (historySurface) => {
            const port = new FakePort()
            const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['Hello'])))
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch, historySurface })
            port.receive(testMessage)
            expect(await port.waitForTerminal('t1')).toMatchObject({ type: 'translation.failed', payload: { error: { reason: 'request-invalid' } } })
            expect(calls).toHaveLength(0)
        })

        it('cancels like any other request', async () => {
            const port = new FakePort()
            let signal: AbortSignal | undefined
            const fetch: FetchLike = (_input, init) => new Promise((_resolve, reject) => {
                signal = init?.signal ?? undefined
                signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
            })
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch, allowConnectionTest: true })
            port.receive(testMessage)
            await vi.waitFor(() => expect(signal).toBeDefined())
            port.receive({ version: 1, type: 'translation.cancel', requestId: 't1' })
            expect(await port.waitForTerminal('t1')).toMatchObject({ type: 'translation.cancelled' })
            expect(signal?.aborted).toBe(true)
        })
    })

    it('compiles with the model’s own capability profile and reports it as user-override', async () => {
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        const settings = structuredClone(TEST_SETTINGS)
        settings.providers[0]!.models[0] = {
            id: 'gpt-4o-mini',
            capabilities: { reasoning: { kind: 'effort', values: ['low', 'high'], canDisable: false }, temperature: { supported: false }, parameterStyle: 'openai.reasoning-effort' },
            generationPreferences: { reasoning: { mode: 'effort', value: 'high' } },
        }
        const events: { event: string; detail?: string | undefined }[] = []
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch, log: (entry) => events.push({ event: entry.event, detail: (entry as { detail?: string }).detail }) })
        port.receive(start())
        await port.waitForTerminal('r1')
        const body = JSON.parse(calls[0]?.init?.body as string) as Record<string, unknown>
        expect(body.reasoning_effort).toBe('high')
        expect(events).toContainEqual({ event: 'translation.capabilities-resolved', detail: 'user-override' })
        // Without the profile gpt-4o-mini is a plain built-in model: no reasoning field.
        const plain = new FakePort()
        const second = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        handleTranslationPort(plain, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch: second.fetch })
        plain.receive(start())
        await plain.waitForTerminal('r1')
        expect(JSON.parse(second.calls[0]?.init?.body as string)).not.toHaveProperty('reasoning_effort')
    })

    it('compiles with the refreshed catalog when the packaged one lacks the model, and the model’s own profile still wins', async () => {
        const settings = structuredClone(TEST_SETTINGS)
        settings.providers[0]!.models[0] = { id: 'glm-5.3', generationPreferences: { reasoning: { mode: 'effort', value: 'max' } } }
        settings.providers[0]!.defaultModelId = 'glm-5.3'
        const catalogs = () => Promise.resolve({ packaged: TEST_PACKAGED_CATALOG, refreshed: TEST_CATALOG })
        const events: { event: string; detail?: string | undefined }[] = []
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch, catalogs, log: (entry) => events.push({ event: entry.event, detail: (entry as { detail?: string }).detail }) })
        port.receive(start())
        await port.waitForTerminal('r1')
        expect(JSON.parse(calls[0]?.init?.body as string)).toMatchObject({ reasoning_effort: 'max' })
        expect(events).toContainEqual({ event: 'translation.capabilities-resolved', detail: 'remote' })

        // Toggle model: compat.thinking-type branch.
        const kimi = structuredClone(settings)
        kimi.providers[0]!.models[0] = { id: 'kimi-k2.6', generationPreferences: { reasoning: { mode: 'disabled' } } }
        kimi.providers[0]!.defaultModelId = 'kimi-k2.6'
        const kimiPort = new FakePort()
        const kimiFetch = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        handleTranslationPort(kimiPort, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(kimi), fetch: kimiFetch.fetch, catalogs })
        kimiPort.receive(start())
        await kimiPort.waitForTerminal('r1')
        const kimiBody = JSON.parse(kimiFetch.calls[0]?.init?.body as string) as Record<string, unknown>
        expect(kimiBody).toMatchObject({ thinking: { type: 'disabled' } })
        expect(kimiBody).not.toHaveProperty('reasoning_effort')

        // The model's own profile replaces the remote one.
        const overridden = structuredClone(kimi)
        overridden.providers[0]!.models[0]!.capabilities = { reasoning: { kind: 'unsupported' }, temperature: { supported: false }, parameterStyle: 'none' }
        const overridePort = new FakePort()
        const overrideFetch = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        handleTranslationPort(overridePort, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(overridden), fetch: overrideFetch.fetch, catalogs })
        overridePort.receive(start())
        await overridePort.waitForTerminal('r1')
        expect(JSON.parse(overrideFetch.calls[0]?.init?.body as string)).not.toHaveProperty('thinking')

        // No readable catalog, or a corrupt refreshed one: the model is unknown and the selection is dropped, translation still runs.
        const corrupt = createChromeCatalogRepository(fakeStorageArea({ capabilityCatalog: 'junk' }))
        const unreadable = vi.fn()
        for (const broken of [undefined, createModelCatalogs(() => corrupt.load(), () => Promise.resolve(TEST_PACKAGED_CATALOG), unreadable), createModelCatalogs(() => corrupt.load(), () => Promise.reject(new Error('unreadable')), unreadable)]) {
            const plain = new FakePort()
            const plainFetch = recordingFetch(() => streamResponse(sseFrames(['ok'])))
            handleTranslationPort(plain, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch: plainFetch.fetch, ...(broken ? { catalogs: broken } : {}) })
            plain.receive(start())
            expect(await plain.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed' })
            expect(JSON.parse(plainFetch.calls[0]?.init?.body as string)).not.toHaveProperty('reasoning_effort')
        }
        expect(unreadable).toHaveBeenCalledOnce()
    })

    it('sends the chosen effort of a packaged model without any refresh', async () => {
        const settings = structuredClone(TEST_SETTINGS)
        settings.providers[0]!.models[0] = { id: 'o4-mini', generationPreferences: { reasoning: { mode: 'effort', value: 'low' } } }
        settings.providers[0]!.defaultModelId = 'o4-mini'
        const details: (string | undefined)[] = []
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch, catalogs: packagedCatalogs, log: (entry) => { if (entry.event === 'translation.capabilities-resolved') details.push((entry as { detail?: string }).detail) } })
        port.receive(start())
        await port.waitForTerminal('r1')
        expect(JSON.parse(calls[0]?.init?.body as string)).toMatchObject({ reasoning_effort: 'low' })
        expect(details).toEqual(['builtin'])
    })

    it('unconfigured provider -> CONFIG_INVALID without any network request', async () => {
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['x'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME,
            settings: memorySettings({ ...TEST_SETTINGS, providers: [], defaultProviderId: undefined }),
            fetch,
        })
        port.receive(start())
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONFIG_INVALID', retryable: false } } })
        expect(calls.length).toBe(0)
    })

    it('401 -> AUTH_INVALID', async () => {
        const port = new FakePort()
        const { fetch } = recordingFetch(() => new Response('{"error":{"message":"bad key"}}', { status: 401 }))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive(start())
        expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'AUTH_INVALID', status: 401 } } })
    })

    it('429 -> RATE_LIMITED retryable; 503 -> PROVIDER_UNAVAILABLE', async () => {
        const port = new FakePort()
        let status = 429
        const { fetch } = recordingFetch(() => new Response('', { status }))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive(start('a'))
        expect(await port.waitForTerminal('a')).toMatchObject({ payload: { error: { code: 'RATE_LIMITED', retryable: true } } })
        status = 503
        port.receive(start('b'))
        expect(await port.waitForTerminal('b')).toMatchObject({ payload: { error: { code: 'PROVIDER_UNAVAILABLE', retryable: true } } })
    })

    it('network failure -> NETWORK_FAILED', async () => {
        const port = new FakePort()
        const { fetch } = recordingFetch(() => {
            throw new TypeError('Failed to fetch')
        })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive(start())
        expect(await port.waitForTerminal('r1')).toMatchObject({ payload: { error: { code: 'NETWORK_FAILED' } } })
    })

    it('stream interrupted -> STREAM_INTERRUPTED', async () => {
        const port = new FakePort()
        const { fetch } = recordingFetch(() => streamResponse(sseFrames(['partial'], { finish: false, done: false })))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive(start())
        expect(await port.waitForTerminal('r1')).toMatchObject({ payload: { error: { code: 'STREAM_INTERRUPTED' } } })
    })

    describe('idle timeout and total cap', () => {
        const deps = (fetch: FetchLike, timing: { idleTimeoutMs: number; maxDurationMs?: number }) => ({
            runtime: TEST_TRANSLATION_RUNTIME,
            settings: memorySettings(TEST_SETTINGS),
            fetch,
            ...timing,
        })

        it('a stream that keeps sending outlives the idle timeout and completes', async () => {
            vi.useFakeTimers()
            const port = new FakePort()
            const { fetch } = recordingFetch((init) => streamResponse(sseFrames(Array.from({ length: 10 }, () => 'x')), { delayMs: 25, signal: init?.signal ?? undefined }))
            handleTranslationPort(port, deps(fetch, { idleTimeoutMs: 120 }))
            port.receive(start())
            await vi.runAllTimersAsync()
            expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed', payload: { text: 'xxxxxxxxxx' } })
        })

        it('silence after the headers -> REQUEST_TIMEOUT / timeout-idle', async () => {
            vi.useFakeTimers()
            const port = new FakePort()
            const log: DiagnosticEvent[] = []
            const { fetch } = recordingFetch((init) => streamResponse(sseFrames(['slow']), { delayMs: 300, signal: init?.signal ?? undefined }))
            handleTranslationPort(port, { ...deps(fetch, { idleTimeoutMs: 40 }), log: (entry) => log.push(entry) })
            port.receive(start())
            await vi.advanceTimersByTimeAsync(39)
            expect(port.posted.some(message => message.type === 'translation.failed')).toBe(false)
            await vi.advanceTimersByTimeAsync(1)
            expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'REQUEST_TIMEOUT', reason: 'timeout-idle', retryable: true } } })
            expect(log.find((entry) => entry.event === 'translation.failed')?.error?.reason).toBe('timeout-idle')
        })

        it('headers that arrive late count against the idle timer', async () => {
            vi.useFakeTimers()
            const late = (delay: number): FetchLike => async (_input, init) => {
                await new Promise((r) => setTimeout(r, delay))
                if (init?.signal?.aborted) throw init.signal.reason
                return streamResponse(sseFrames(['ok']))
            }
            const slow = new FakePort()
            handleTranslationPort(slow, deps(late(200), { idleTimeoutMs: 40 }))
            slow.receive(start())
            await vi.advanceTimersByTimeAsync(40)
            await vi.runAllTimersAsync()
            expect(await slow.waitForTerminal('r1')).toMatchObject({ payload: { error: { code: 'REQUEST_TIMEOUT', reason: 'timeout-idle' } } })

            const inTime = new FakePort()
            handleTranslationPort(inTime, deps(late(20), { idleTimeoutMs: 150 }))
            inTime.receive(start())
            await vi.runAllTimersAsync()
            expect(await inTime.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed' })
        })

        it('a stream that never ends hits the total cap -> REQUEST_TIMEOUT / timeout-total', async () => {
            vi.useFakeTimers()
            const port = new FakePort()
            const { fetch } = recordingFetch((init) => streamResponse(sseFrames(Array.from({ length: 50 }, () => 'x')), { delayMs: 15, signal: init?.signal ?? undefined }))
            handleTranslationPort(port, deps(fetch, { idleTimeoutMs: 200, maxDurationMs: 90 }))
            port.receive(start())
            await vi.advanceTimersByTimeAsync(89)
            expect(port.posted.some(message => message.type === 'translation.failed')).toBe(false)
            await vi.advanceTimersByTimeAsync(1)
            expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'REQUEST_TIMEOUT', reason: 'timeout-total' } } })
        })

        it('cancel and disconnect clear both timers', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
            try {
                const cancelled = new FakePort()
                // Hangs until aborted, so the only timers alive are the handler's.
                const fetch: FetchLike = (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
                handleTranslationPort(cancelled, deps(fetch, { idleTimeoutMs: 60_000, maxDurationMs: 600_000 }))
                cancelled.receive(start())
                await vi.advanceTimersByTimeAsync(5)
                expect(vi.getTimerCount()).toBe(2)
                cancelled.receive({ version: 1, type: 'translation.cancel', requestId: 'r1' })
                await vi.advanceTimersByTimeAsync(5)
                expect(cancelled.posted.at(-1)?.type).toBe('translation.cancelled')
                expect(vi.getTimerCount()).toBe(0)

                const dropped = new FakePort()
                handleTranslationPort(dropped, deps(fetch, { idleTimeoutMs: 60_000, maxDurationMs: 600_000 }))
                dropped.receive(start('r2'))
                await vi.advanceTimersByTimeAsync(5)
                dropped.disconnect()
                await vi.advanceTimersByTimeAsync(5)
                expect(vi.getTimerCount()).toBe(0)
            } finally {
                vi.useRealTimers()
            }
        })
    })

    describe('wait time per model and worker keepalive', () => {
        /** Answers nothing until aborted. */
        const silent: FetchLike = (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
        const withWait = (idleTimeoutSeconds?: 120 | 300): Settings => {
            const settings = structuredClone(TEST_SETTINGS), provider = settings.providers[0]!
            provider.models = provider.models.map(model => ({ ...model, ...(model.id === provider.defaultModelId && idleTimeoutSeconds ? { idleTimeoutSeconds } : {}) }))
            return settings
        }
        const terminalOf = (port: FakePort) => port.posted.find(message => ['translation.completed', 'translation.failed', 'translation.cancelled'].includes(message.type))

        it.each([[undefined, 60_000], [120, 120_000], [300, 300_000]] as const)('a model set to %s waits %i ms for data', async (seconds, limit) => {
            vi.useFakeTimers()
            const port = new FakePort()
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(withWait(seconds)), fetch: silent })
            port.receive(start())
            await vi.advanceTimersByTimeAsync(limit - 1)
            expect(terminalOf(port)).toBeUndefined()
            await vi.advanceTimersByTimeAsync(1)
            expect(terminalOf(port)).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'REQUEST_TIMEOUT', reason: 'timeout-idle' } } })
        })

        it('data restarts the wait, and the ten-minute cap still applies', async () => {
            vi.useFakeTimers()
            const run = (count: number, delayMs: number, seconds: 120 | 300) => {
                const port = new FakePort()
                const { fetch } = recordingFetch((init) => streamResponse(sseFrames(Array.from({ length: count }, () => 'x')), { delayMs, signal: init?.signal ?? undefined }))
                handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(withWait(seconds)), fetch })
                port.receive(start())
                return port
            }
            const steady = run(3, 100_000, 120), endless = run(5, 250_000, 300)
            await vi.advanceTimersByTimeAsync(599_999)
            expect(terminalOf(steady)).toMatchObject({ type: 'translation.completed', payload: { text: 'xxx' } })
            expect(terminalOf(endless)).toBeUndefined()
            await vi.advanceTimersByTimeAsync(1)
            expect(terminalOf(endless)).toMatchObject({ payload: { error: { reason: 'timeout-total' } } })
        })

        it('a connection test uses the wait time filled in on the page', async () => {
            vi.useFakeTimers()
            const port = new FakePort()
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(withWait()), fetch: silent, allowConnectionTest: true })
            port.receive({ version: 1, type: 'translation.test', requestId: 't1', payload: { provider: withWait(120).providers[0] } })
            await vi.advanceTimersByTimeAsync(119_999)
            expect(terminalOf(port)).toBeUndefined()
            await vi.advanceTimersByTimeAsync(1)
            expect(terminalOf(port)).toMatchObject({ requestId: 't1', payload: { error: { reason: 'timeout-idle' } } })
        })

        it.each(['completed', 'failed', 'cancelled', 'disconnected'] as const)('keeps the worker alive only until the request is %s', async (end) => {
            vi.useFakeTimers()
            const port = new FakePort(), keepAlive = vi.fn()
            const { fetch } = recordingFetch((init) => streamResponse(sseFrames(['x']), { delayMs: 45_000, signal: init?.signal ?? undefined }))
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(withWait()), fetch: end === 'completed' ? fetch : silent, keepAlive })
            await vi.advanceTimersByTimeAsync(60_000)
            expect(keepAlive).not.toHaveBeenCalled()
            port.receive(start())
            await vi.advanceTimersByTimeAsync(KEEP_ALIVE_INTERVAL_MS - 1)
            expect(keepAlive).not.toHaveBeenCalled()
            await vi.advanceTimersByTimeAsync(1)
            expect(keepAlive).toHaveBeenCalledTimes(1)
            await vi.advanceTimersByTimeAsync(KEEP_ALIVE_INTERVAL_MS)
            expect(keepAlive).toHaveBeenCalledTimes(2)
            if (end === 'cancelled') port.receive({ version: 1, type: 'translation.cancel', requestId: 'r1' })
            if (end === 'disconnected') port.disconnect()
            if (end === 'completed' || end === 'failed') await vi.advanceTimersByTimeAsync(200_000)
            else await vi.advanceTimersByTimeAsync(0)
            if (end !== 'disconnected') expect(terminalOf(port)?.type).toBe(`translation.${end}`)
            const calls = keepAlive.mock.calls.length
            await vi.advanceTimersByTimeAsync(600_000)
            expect(keepAlive).toHaveBeenCalledTimes(calls)
        })
    })

    it('cancel aborts the fetch signal, ends with cancelled, and is idempotent', async () => {
        vi.useFakeTimers()
        const port = new FakePort()
        const { fetch, calls } = recordingFetch((init) => streamResponse(sseFrames(['a', 'b', 'c', 'd']), { delayMs: 15, signal: init?.signal ?? undefined }))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive(start())
        await vi.advanceTimersByTimeAsync(15)
        port.receive({ version: 1, type: 'translation.cancel', requestId: 'r1' })
        port.receive({ version: 1, type: 'translation.cancel', requestId: 'r1' })
        port.receive({ version: 1, type: 'translation.cancel', requestId: 'does-not-exist' })
        await vi.runAllTimersAsync()
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toEqual({ version: 1, type: 'translation.cancelled', requestId: 'r1' })
        expect(calls[0]?.init?.signal?.aborted).toBe(true)
        const terminals = port.posted.filter((m) => m.type === 'translation.completed' || m.type === 'translation.failed' || m.type === 'translation.cancelled')
        expect(terminals.length).toBe(1)
    })

    it('disconnect aborts every in-flight request and stops posting', async () => {
        vi.useFakeTimers()
        const port = new FakePort()
        const { fetch, calls } = recordingFetch((init) => streamResponse(sseFrames(['a', 'b', 'c']), { delayMs: 15, signal: init?.signal ?? undefined }))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive(start('x'))
        port.receive(start('y'))
        await vi.advanceTimersByTimeAsync(15)
        port.disconnect()
        await vi.runAllTimersAsync()
        expect(calls.every((c) => c.init?.signal?.aborted)).toBe(true)
        expect(port.posted.every((m) => m.type === 'translation.started' || m.type === 'translation.resolved' || m.type === 'translation.delta')).toBe(true)
    })

    it('rejects invalid messages without touching settings or network', async () => {
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['x'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive({ version: 2, type: 'translation.start', requestId: 'v2', payload: start().payload })
        port.receive({ version: 1, type: 'translation.fetch', requestId: 'bad-type', payload: { url: 'https://evil.example' } })
        port.receive('garbage')
        await vi.waitFor(() => expect(port.posted).toHaveLength(2))
        expect(calls.length).toBe(0)
        expect(port.posted.map((m) => [m.type, m.requestId])).toEqual([
            ['translation.failed', 'v2'],
            ['translation.failed', 'bad-type'],
        ])
    })

    it('a retry with a new requestId does not receive events from the old stream', async () => {
        vi.useFakeTimers()
        const port = new FakePort()
        const { fetch } = recordingFetch((init) => streamResponse(sseFrames(['old-1', 'old-2', 'old-3']), { delayMs: 15, signal: init?.signal ?? undefined }))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch })
        port.receive(start('old'))
        await vi.advanceTimersByTimeAsync(15)
        port.receive({ version: 1, type: 'translation.cancel', requestId: 'old' })
        port.receive(start('new'))
        await vi.runAllTimersAsync()
        await port.waitForTerminal('old')
        await port.waitForTerminal('new')
        const newMessages = port.posted.filter((m) => m.requestId === 'new')
        expect(newMessages.every((m) => m.requestId === 'new')).toBe(true)
        expect(newMessages.at(-1)?.type).toBe('translation.completed')
    })
})

describe('history recording', () => {
    const setupHistory = (options: { surface?: 'quick' | 'workbench' | undefined; enabled?: boolean; maxItems?: number; notify?: () => Promise<void>; failWith?: Error; respond?: (init: RequestInit | undefined) => Response } = {}) => {
        const port = new FakePort()
        const history = memoryHistory()
        if (options.failWith) history.failWith = options.failWith
        const notified: number[] = []
        const events: string[] = []
        const settings = structuredClone(TEST_SETTINGS)
        settings.history.enabled = options.enabled ?? true
        if (options.maxItems !== undefined) settings.history.maxItems = options.maxItems
        const { fetch } = recordingFetch(options.respond ?? (() => streamResponse(sseFrames(['你', '好'], { usage: true }))))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME,
            settings: memorySettings(settings),
            fetch,
            history,
            historySurface: 'surface' in options ? options.surface : 'workbench',
            onHistoryRecorded: options.notify ?? (async () => { notified.push(1) }),
            log: (event) => events.push(event.event),
        })
        return { port, history, notified, events }
    }

    it('stores a completed translation, returns its id and notifies open pages', async () => {
        const { port, history, notified } = setupHistory()
        port.receive(start('r1', 'Hello'))
        const terminal = await port.waitForTerminal('r1')
        expect(history.items).toHaveLength(1)
        expect(terminal).toMatchObject({ type: 'translation.completed', payload: { text: '你好', historyId: history.items[0]!.id } })
        expect(history.items[0]).toMatchObject({
            outputRenderingFormat: 'inherit' as const,
            text: 'Hello', result: '你好', resultTruncated: false, sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate',
            providerId: 'p1', providerName: 'Test Provider', modelId: 'gpt-4o-mini', surface: 'workbench', usage: { inputTokens: 5, outputTokens: 2 },
        })
        expect(JSON.stringify(history.items)).not.toContain('sk-test-secret')
        expect(JSON.stringify(history.items)).not.toContain('api.example.com')
        expect(notified).toHaveLength(1)
    })

    it('records known output truncation without changing the successful translation outcome', async () => {
        const terminal = new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n')
        const { port, history } = setupHistory({ respond: () => streamResponse([...sseFrames(['cut'], { finish: false, done: false }), terminal]) })
        port.receive(start('cut', 'Original'))
        expect(await port.waitForTerminal('cut')).toMatchObject({ type: 'translation.completed', payload: { text: 'cut', truncated: true } })
        expect(history.items[0]).toMatchObject({ result: 'cut', resultTruncated: true })
    })

    it('does not record cancelled or failed requests', async () => {
        vi.useFakeTimers()
        const cancelled = setupHistory({ respond: (init) => streamResponse(sseFrames(['a', 'b', 'c', 'd']), { delayMs: 15, signal: init?.signal ?? undefined }) })
        cancelled.port.receive(start('r1'))
        await vi.advanceTimersByTimeAsync(15)
        cancelled.port.receive({ version: 1, type: 'translation.cancel', requestId: 'r1' })
        await vi.runAllTimersAsync()
        expect(await cancelled.port.waitForTerminal('r1')).toMatchObject({ type: 'translation.cancelled' })
        expect(cancelled.history.items).toHaveLength(0)
        const failed = setupHistory({ respond: () => new Response('{"error":{"message":"bad key"}}', { status: 401 }) })
        failed.port.receive(start('r2'))
        await vi.runAllTimersAsync()
        expect(await failed.port.waitForTerminal('r2')).toMatchObject({ type: 'translation.failed' })
        expect(failed.history.items).toHaveLength(0)
    })

    it('skips ports without a history surface and disabled history', async () => {
        const noSurface = setupHistory({ surface: undefined })
        noSurface.port.receive(start('r1'))
        expect(await noSurface.port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed' })
        expect(noSurface.history.items).toHaveLength(0)
        const disabled = setupHistory({ enabled: false })
        disabled.port.receive(start('r1'))
        const terminal = await disabled.port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.completed' })
        if (terminal.type === 'translation.completed') {
            expect(terminal.payload.historyId).toBeUndefined()
            expect(terminal.payload.historyWarning).toBeUndefined()
        }
        expect(disabled.history.items).toHaveLength(0)
        expect(disabled.notified).toHaveLength(0)
    })

    it('still completes the translation when the store fails', async () => {
        const { port, events, notified } = setupHistory({ failWith: new TranslationError('STORAGE_FAILED', 'History could not be saved.') })
        port.receive(start('r1'))
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.completed', payload: { text: '你好', historyWarning: 'history-failed' } })
        if (terminal.type === 'translation.completed') expect(terminal.payload.historyId).toBeUndefined()
        expect(events).toContain('history.write-failed')
        expect(notified).toHaveLength(0)
    })

    it('reports capacity without failing a translation, while existing starred keys remain writable', async () => {
        const { port, history, notified } = setupHistory({ maxItems: 100 })
        await history.importMany(Array.from({ length: 100 }, (_, index) => ({ outputRenderingFormat: 'inherit' as const, schemaVersion: 1, id: `star-${index}`, dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, text: index === 0 ? 'Hello' : `starred ${index}`, result: 'kept', actionId: 'translate', actionName: 'Translate', providerId: 'p1', providerName: 'Test Provider', modelId: 'gpt-4o-mini', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', surface: 'workbench', favorite: true })), { maxItems: 100 })
        port.receive(start('full', 'New passage'))
        const full = await port.waitForTerminal('full')
        expect(full).toMatchObject({ type: 'translation.completed', payload: { text: '你好', historyWarning: 'history-capacity', usage: { outputTokens: 2 } } })
        if (full.type === 'translation.completed') expect(full.payload.historyId).toBeUndefined()
        expect(history.items).toHaveLength(100)
        expect(notified).toHaveLength(0)
        port.receive(start('existing', 'Hello'))
        const existing = await port.waitForTerminal('existing')
        expect(existing).toMatchObject({ type: 'translation.completed', payload: { historyId: 'star-0' } })
        if (existing.type === 'translation.completed') expect(existing.payload.historyWarning).toBeUndefined()
        expect(history.items.find((item) => item.id === 'star-0')).toMatchObject({ favorite: true, result: '你好' })
        expect(notified).toHaveLength(1)
    })
    it.each([false, true])('preserves a saved id when notification fails (synchronous=%s)', async (synchronous) => {
        const { port, history, events } = setupHistory({ notify: () => { if (synchronous) throw new Error('notification failed'); return Promise.reject(new Error('notification failed')) } })
        port.receive(start('notify'))
        const terminal = await port.waitForTerminal('notify')
        expect(terminal).toMatchObject({ type: 'translation.completed', payload: { historyId: history.items[0]!.id } })
        if (terminal.type === 'translation.completed') expect(terminal.payload.historyWarning).toBeUndefined()
        expect(events).toContain('history.notify-failed')
        expect(events).not.toContain('history.write-failed')
    })
})

describe('dictionary mode and vocabulary bookkeeping', () => {
    const setupVocabulary = (options: { surface?: 'quick' | 'workbench' | undefined; dictionaryMode?: boolean; autoCollect?: boolean; actionId?: string; failWith?: Error; notify?: () => Promise<void> } = {}) => {
        const port = new FakePort()
        const vocabulary = memoryVocabulary()
        if (options.failWith) vocabulary.failWith = options.failWith
        const notified: number[] = []
        const events: string[] = []
        const settings = structuredClone(TEST_SETTINGS)
        settings.vocabulary = { dictionaryMode: options.dictionaryMode ?? true, autoCollect: options.autoCollect ?? false, highlight: false }
        const { fetch, calls } = recordingFetch(() => streamResponse(sseFrames(['你', '好'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME,
            settings: memorySettings(settings),
            fetch,
            history: memoryHistory(),
            historySurface: 'surface' in options ? options.surface : 'workbench',
            vocabulary,
            onVocabularyChanged: options.notify ?? (async () => { notified.push(1) }),
            log: (event) => events.push(event.event),
        })
        const requestBody = (index = 0): { messages: { role: string; content: string }[] } => JSON.parse(calls[index]?.init?.body as string) as { messages: { role: string; content: string }[] }
        const startWith = (requestId: string, text: string) => ({ ...start(requestId, text), payload: { ...start(requestId, text).payload, ...(options.actionId ? { actionId: options.actionId } : {}) } })
        return { port, vocabulary, notified, events, requestBody, startWith, calls }
    }

    it('still attempts Quick after session failure while auto-collect/touch each commit once and translation remains completed', async () => {
        const session = { set: vi.fn(() => Promise.reject(new Error('private notification'))) }
        const quick = vi.fn()
        const { port, vocabulary, events, calls } = setupVocabulary({ autoCollect: true, notify: () => notifyVocabularyChanged(session, quick) })
        port.receive(start('first', 'serendipity'))
        expect(await port.waitForTerminal('first')).toMatchObject({ type: 'translation.completed', payload: { text: '你好' } })
        const before = { ...vocabulary.items[0]! }
        expect(before.reviewCount).toBe(0)
        port.receive(start('second', 'serendipity'))
        expect(await port.waitForTerminal('second')).toMatchObject({ type: 'translation.completed', payload: { text: '你好' } })
        expect(vocabulary.items).toEqual([{ ...before, updatedAt: before.updatedAt + 1, reviewCount: 1 }])
        expect(session.set).toHaveBeenCalledTimes(2)
        expect(quick).toHaveBeenCalledTimes(2)
        expect(calls).toHaveLength(2)
        expect(events.filter((event) => event === 'vocabulary.notify-failed')).toHaveLength(2)
        expect(port.posted.filter((message) => message.type === 'translation.completed')).toHaveLength(2)
    })

    it('sends the dictionary prompt for a single word and flags it on resolved', async () => {
        const { port, requestBody } = setupVocabulary()
        port.receive(start('r1', 'serendipity'))
        await port.waitForTerminal('r1')
        expect(requestBody().messages[0]?.content).toContain('dictionary')
        expect(requestBody().messages[1]?.content).toBe('Look up this word: serendipity')
        expect(port.posted.find((m) => m.type === 'translation.resolved')).toMatchObject({ payload: { dictionary: true } })
        port.receive(start('r2', 'ice cream'))
        await port.waitForTerminal('r2')
        expect(requestBody(1).messages[0]?.content).not.toContain('dictionary')
        const resolved = port.posted.filter((m) => m.type === 'translation.resolved')[1]
        expect(resolved && 'payload' in resolved && 'dictionary' in resolved.payload).toBe(false)
    })

    it('translates single words normally when dictionary mode is off or the action is not translate', async () => {
        const off = setupVocabulary({ dictionaryMode: false })
        off.port.receive(start('r1', 'serendipity'))
        await off.port.waitForTerminal('r1')
        expect(off.requestBody().messages[0]?.content).not.toContain('dictionary')
        expect(JSON.stringify(off.port.posted)).not.toContain('"dictionary"')
        const polish = setupVocabulary({ actionId: 'polish' })
        polish.port.receive(polish.startWith('r1', 'serendipity'))
        await polish.port.waitForTerminal('r1')
        expect(polish.requestBody().messages[0]?.content).not.toContain('dictionary')
    })

    it('auto-collects single words only when enabled and bumps review counts for saved terms', async () => {
        const { port, vocabulary, notified, events } = setupVocabulary({ autoCollect: true })
        port.receive(start('r1', 'serendipity'))
        await port.waitForTerminal('r1')
        expect(vocabulary.items).toHaveLength(1)
        expect(vocabulary.items[0]).toMatchObject({ term: 'serendipity', description: '你好', sourceLanguage: 'en', targetLanguage: 'zh-Hans', reviewCount: 0 })
        expect(notified).toHaveLength(1)
        expect(events).toContain('vocabulary.auto-collected')
        port.receive(start('r2', 'serendipity'))
        await port.waitForTerminal('r2')
        expect(vocabulary.items).toHaveLength(1)
        expect(vocabulary.items[0]?.reviewCount).toBe(1)
        expect(vocabulary.items[0]?.description).toBe('你好')
        expect(events).toContain('vocabulary.reviewed')
        // Phrases are never auto-collected, but a saved phrase is reviewed.
        port.receive(start('r3', 'ice cream'))
        await port.waitForTerminal('r3')
        expect(vocabulary.items).toHaveLength(1)
        await vocabulary.collect({ term: 'ice cream', description: 'x', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        port.receive(start('r4', 'Ice Cream'))
        await port.waitForTerminal('r4')
        expect(vocabulary.items.find((item) => item.term === 'ice cream')?.reviewCount).toBe(1)
        expect(events).toContain('vocabulary.reviewed')
        expect(notified).toHaveLength(3)
    })

    it('auto-collects and counts the same spelling per source language', async () => {
        const { port, vocabulary } = setupVocabulary({ autoCollect: true })
        for (const [index, sourceLanguage] of ['auto', 'de', 'en', 'de'].entries()) {
            const id = `r${index}`, message = start(id, 'Gift')
            port.receive({ ...message, payload: { ...message.payload, sourceLanguage } })
            await port.waitForTerminal(id)
        }
        expect(vocabulary.items.map(item => [item.sourceLanguage, item.reviewCount]).sort()).toEqual([['de', 1], ['en', 1]])
    })

    it('only reviews when auto-collect is off, and skips surfaces that do not record', async () => {
        const off = setupVocabulary()
        off.port.receive(start('r1', 'serendipity'))
        await off.port.waitForTerminal('r1')
        expect(off.vocabulary.items).toHaveLength(0)
        expect(off.notified).toHaveLength(0)
        await off.vocabulary.collect({ term: 'serendipity', description: 'x', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        off.port.receive(start('r2', 'serendipity'))
        await off.port.waitForTerminal('r2')
        expect(off.vocabulary.items[0]?.reviewCount).toBe(1)
        const noSurface = setupVocabulary({ surface: undefined, autoCollect: true })
        noSurface.port.receive(start('r1', 'serendipity'))
        await noSurface.port.waitForTerminal('r1')
        expect(noSurface.vocabulary.items).toHaveLength(0)
        const sentence = setupVocabulary({ autoCollect: true })
        sentence.port.receive(start('r1', 'A whole sentence' + String.fromCharCode(10) + 'with a line break.'))
        await sentence.port.waitForTerminal('r1')
        expect(sentence.vocabulary.items).toHaveLength(0)
    })

    it('still completes the translation when the vocabulary store fails', async () => {
        const { port, events, notified } = setupVocabulary({ autoCollect: true, failWith: new TranslationError('STORAGE_FAILED', 'The word could not be saved.') })
        port.receive(start('r1', 'serendipity'))
        expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed', payload: { text: '你好' } })
        expect(events).toContain('vocabulary.write-failed')
        expect(notified).toHaveLength(0)
    })
})
