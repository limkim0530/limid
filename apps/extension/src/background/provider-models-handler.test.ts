import { providerModelsWorkerMessageV1Schema, type ProviderModelsDraft } from '@limid/contracts/provider-models'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ControlledProviderModelsPort, modelsDeferred } from '../test-utils/provider-models-port'
import { createProviderModelsHandler, type ProviderModelsHandlerDeps } from './provider-models-handler'

const connection: ProviderModelsDraft = { protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'synthetic' }
const start = (requestId = 'request-1', draft = connection) => ({ version: 1, type: 'provider-models.start', requestId, payload: { connection: draft } })
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
const deps = (): ProviderModelsHandlerDeps => ({ extensionId: 'extension-id', fetch: vi.fn(async () => json({ data: [{ id: 'model-a' }] })) })
const flush = async () => { for (let index = 0; index < 15; index++) await Promise.resolve() }
const reply = (port: ControlledProviderModelsPort) => providerModelsWorkerMessageV1Schema.parse(port.postMessage.mock.calls.at(-1)?.[0])
afterEach(() => { vi.useRealTimers() })

describe('real Options-only provider models Worker handler', () => {
    it.each([
        undefined, { id: 'other', url: 'chrome-extension://extension-id/options.html' }, { id: 'extension-id' },
        { id: 'extension-id', url: 'https://example.com/options.html' }, { id: 'extension-id', url: 'chrome-extension://other/options.html' },
        { id: 'extension-id', url: 'chrome-extension://extension-id/sidepanel.html' }, { id: 'extension-id', url: 'chrome-extension://extension-id/options.html/extra' },
        { id: 'extension-id', url: 'chrome-extension://extension-id/fake/options.html' },
    ])('rejects sender %j without network access', async sender => {
        const port = new ControlledProviderModelsPort(); port.sender = sender
        const options = deps(); createProviderModelsHandler(options)(port)
        port.emit(start()); await flush()
        expect(port.disconnect).toHaveBeenCalledTimes(1)
        expect(options.fetch).not.toHaveBeenCalled()
        expect(port.postMessage).not.toHaveBeenCalled()
    })
    it('accepts an unsaved four-field draft, validates it and completes after its one GET without an authorization step', async () => {
        const pending = modelsDeferred<Response>()
        const options = deps(); options.fetch = vi.fn(() => pending.promise)
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port)
        port.emit({ ...start(), payload: { connection: { ...connection, name: '', models: [], nextUrl: 'https://elsewhere.invalid' } } }); await flush()
        expect(options.fetch).toHaveBeenCalledTimes(1)
        expect(String(vi.mocked(options.fetch).mock.calls[0]?.[0])).toMatch(/^https:\/\/example\.com\/v1\/models/)
        expect(port.postMessage).not.toHaveBeenCalled()
        pending.resolve(json({ data: [{ id: 'model-a' }] })); await flush()
        expect(reply(port)).toEqual({ version: 1, type: 'provider-models.completed', requestId: 'request-1', payload: { modelIds: ['model-a'], truncated: false } })
        expect(port.messages.size).toBe(0); expect(port.disconnects.size).toBe(0)
    })
    it.each([{}, { ...connection, apiKey: 'injection\r\n' }, { ...connection, dialect: 'custom-bearer' }, { ...connection, baseUrl: 'http://public.example.com' }])('rejects invalid request %j before any GET', async raw => {
        const options = deps(); const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port)
        port.emit({ ...start(), payload: { connection: raw } }); await flush()
        expect(reply(port).type).toBe('provider-models.failed')
        expect(options.fetch).not.toHaveBeenCalled()
    })
    it('records a failure once, without the key or the address', async () => {
        const options = { ...deps(), log: vi.fn(), fetch: vi.fn(async () => new Response('synthetic', { status: 401 })) }
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port)
        port.emit(start()); await flush()
        expect(reply(port).type).toBe('provider-models.failed')
        expect(options.log).toHaveBeenCalledOnce()
        expect(options.log.mock.lastCall?.[0]).toMatchObject({ event: 'provider-models.failed', error: { code: 'AUTH_INVALID', status: 401 } })
        expect(JSON.stringify(options.log.mock.calls)).not.toMatch(/synthetic|example\.com/)
    })
    it('cannot safely associate an unsafe frame and disconnects instead of echoing it', () => {
        const options = deps(); const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port)
        port.emit({ ...start('private/key'), payload: null })
        expect(port.disconnect).toHaveBeenCalledTimes(1); expect(port.postMessage).not.toHaveBeenCalled()
        expect(options.fetch).not.toHaveBeenCalled()
    })
    it.each(['standard', 'custom'] as const)('uses the real adapter and current %s dialect for the same Gemini bare/null response', async dialect => {
        const options = deps()
        options.fetch = vi.fn(async () => json({ models: [{ name: 'gemini-3.1-pro-preview', supportedGenerationMethods: null, description: 'private-models-body' }], error: null, nextPageToken: null }))
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port)
        port.emit(start('gemini-current', { ...connection, protocol: 'gemini-generate-content', dialect }))
        await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledTimes(1))
        if (dialect === 'custom') expect(reply(port)).toEqual({ version: 1, type: 'provider-models.completed', requestId: 'gemini-current', payload: { modelIds: ['gemini-3.1-pro-preview'], truncated: false } })
        else expect(reply(port)).toMatchObject({ type: 'provider-models.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'models-response-invalid' } } })
        expect(options.fetch).toHaveBeenCalledTimes(1)
        expect(JSON.stringify(port.postMessage.mock.calls)).not.toMatch(/private-models-body|synthetic|supportedGenerationMethods|description/)
        expect(port.messages.size).toBe(0); expect(port.disconnects.size).toBe(0)
    })
    it.each(['complete', 'invalid-page'] as const)('keeps custom nullable pagination atomic through the real Worker: %s', async outcome => {
        const options = deps()
        options.fetch = vi.fn().mockResolvedValueOnce(json({ models: [{ name: 'first' }, { name: 'models/first' }], error: null, nextPageToken: 'next & 一' }))
            .mockResolvedValueOnce(json({ models: [{ name: outcome === 'invalid-page' ? 'wrong/a' : 'second' }], error: null, nextPageToken: null }))
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port)
        port.emit(start('gemini-pages', { ...connection, protocol: 'gemini-generate-content' }))
        await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledTimes(1))
        expect(options.fetch).toHaveBeenCalledTimes(2)
        if (outcome === 'complete') expect(reply(port)).toEqual({ version: 1, type: 'provider-models.completed', requestId: 'gemini-pages', payload: { modelIds: ['first', 'second'], truncated: false } })
        else {
            expect(reply(port)).toMatchObject({ type: 'provider-models.failed', payload: { error: { reason: 'models-response-invalid' } } })
            expect(JSON.stringify(port.postMessage.mock.calls)).not.toContain('first')
        }
        expect(port.messages.size).toBe(0); expect(port.disconnects.size).toBe(0)
    })
    it.each(['cancel', 'disconnect', 'second-start'])('retires before a pending GET returns after %s', async action => {
        const pending = modelsDeferred<Response>(); const options = deps(); options.fetch = vi.fn(() => pending.promise)
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port); port.emit(start()); await flush()
        expect(options.fetch).toHaveBeenCalledTimes(1)
        if (action === 'cancel') port.emit({ version: 1, type: 'provider-models.cancel', requestId: 'request-1' })
        else if (action === 'disconnect') port.emitDisconnect()
        else port.emit(start('another'))
        pending.resolve(json({ data: [{ id: 'late-model' }] })); await flush()
        expect(port.postMessage).not.toHaveBeenCalled()
        port.addedMessages[0]?.(start('late')); await flush(); expect(options.fetch).toHaveBeenCalledTimes(1)
    })
    it('ignores a well-formed cancel for another request ID', async () => {
        const pending = modelsDeferred<Response>(); const options = deps(); options.fetch = vi.fn(() => pending.promise)
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port); port.emit(start()); await flush()
        port.emit({ version: 1, type: 'provider-models.cancel', requestId: 'wrong-id' })
        pending.resolve(json({ data: [] })); await flush()
        expect(reply(port).type).toBe('provider-models.completed')
    })
    it('holds four unsettled slots through cancellation, then releases exactly once in finally', async () => {
        const gate = modelsDeferred<undefined>(); const options = deps(); options.fetch = vi.fn(() => gate.promise.then(() => json({ data: [{ id: 'model-a' }] })))
        const handle = createProviderModelsHandler(options)
        const ports = Array.from({ length: 4 }, (_, index) => { const port = new ControlledProviderModelsPort(); handle(port); port.emit(start(`r-${index}`)); return port })
        await flush()
        ports[0]!.emit({ version: 1, type: 'provider-models.cancel', requestId: 'r-0' })
        const busy = new ControlledProviderModelsPort(); handle(busy); busy.emit(start('busy'))
        expect(reply(busy)).toMatchObject({ type: 'provider-models.failed', payload: { error: { reason: 'models-busy' } } })
        expect(options.fetch).toHaveBeenCalledTimes(4)
        gate.resolve(undefined); await flush()
        const after = new ControlledProviderModelsPort(); handle(after); after.emit(start('after')); await flush()
        expect(reply(after)).toMatchObject({ type: 'provider-models.completed' })
        expect(options.fetch).toHaveBeenCalledTimes(5)
        expect(ports[0]!.postMessage).not.toHaveBeenCalled()
    })
    it('total timeout sends one failure while a GET is unresolved, holds its slot and ignores the late response', async () => {
        vi.useFakeTimers()
        const gate = modelsDeferred<undefined>(); const options = { ...deps(), maxDurationMs: 100 }
        options.fetch = vi.fn(() => gate.promise.then(() => json({ data: [{ id: 'late-model' }] })))
        const handle = createProviderModelsHandler(options)
        const ports = Array.from({ length: 4 }, (_, index) => { const port = new ControlledProviderModelsPort(); handle(port); port.emit(start(`r-${index}`)); return port })
        await vi.advanceTimersByTimeAsync(100)
        for (const port of ports) expect(reply(port)).toMatchObject({ payload: { error: { reason: 'models-timeout-total' } } })
        const busy = new ControlledProviderModelsPort(); handle(busy); busy.emit(start('busy'))
        expect(reply(busy)).toMatchObject({ payload: { error: { reason: 'models-busy' } } })
        gate.resolve(undefined); await flush()
        expect(options.fetch).toHaveBeenCalledTimes(4)
        for (const port of ports) expect(port.postMessage).toHaveBeenCalledTimes(1)
        expect(JSON.stringify(ports.map(port => port.postMessage.mock.calls))).not.toContain('late-model')
        expect(vi.getTimerCount()).toBe(0)
    })
    it('idle starts with GET, is refreshed by headers/chunks and total remains a separate cap', async () => {
        vi.useFakeTimers()
        const headers = modelsDeferred<Response>()
        let bodyController!: ReadableStreamDefaultController<Uint8Array>
        const cancel = vi.fn()
        const body = new ReadableStream<Uint8Array>({ start(controller) { bodyController = controller }, cancel })
        const options = { ...deps(), idleTimeoutMs: 100, maxDurationMs: 350 }; options.fetch = vi.fn(() => headers.promise)
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port); port.emit(start()); await flush()
        await vi.advanceTimersByTimeAsync(90)
        headers.resolve(new Response(body)); await flush()
        await vi.advanceTimersByTimeAsync(90)
        bodyController.enqueue(new TextEncoder().encode('{"data":[')); await flush()
        await vi.advanceTimersByTimeAsync(90)
        bodyController.enqueue(new TextEncoder().encode('{"id":"model-a"}')); await flush()
        expect(port.postMessage).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(80)
        expect(reply(port)).toMatchObject({ payload: { error: { reason: 'models-timeout-total' } } })
        await flush(); expect(body.locked).toBe(false); expect(cancel).toHaveBeenCalledTimes(1)
        expect(port.postMessage).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0)
    })
    it('idle timeout aborts a stalled GET and rejects a late response without a second terminal', async () => {
        vi.useFakeTimers()
        const pending = modelsDeferred<Response>(); const options = { ...deps(), idleTimeoutMs: 100 }; options.fetch = vi.fn(() => pending.promise)
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port); port.emit(start()); await flush()
        await vi.advanceTimersByTimeAsync(100)
        expect(reply(port)).toMatchObject({ payload: { error: { reason: 'models-timeout-idle' } } })
        const cancel = vi.fn(); pending.resolve(new Response(new ReadableStream({ cancel }))); await flush()
        expect(cancel).toHaveBeenCalledTimes(1); expect(port.postMessage).toHaveBeenCalledTimes(1)
    })
    it('retires its owner before terminal posting can synchronously disconnect or send a second start', async () => {
        const options = deps(); const port = new ControlledProviderModelsPort()
        port.postMessage.mockImplementation(() => { port.emit(start('reentrant')); port.emitDisconnect() })
        createProviderModelsHandler(options)(port); port.emit(start()); await flush()
        expect(port.postMessage).toHaveBeenCalledTimes(1); expect(options.fetch).toHaveBeenCalledTimes(1)
        expect(port.messages.size).toBe(0); expect(port.disconnects.size).toBe(0)
    })
    it('maps unknown fetch failures to a fixed discovery message', async () => {
        const options = deps(); options.fetch = vi.fn(async () => { throw new Error('private-url-key') })
        const port = new ControlledProviderModelsPort(); createProviderModelsHandler(options)(port); port.emit(start()); await flush()
        expect(reply(port)).toMatchObject({ payload: { error: { reason: 'models-network-failed' } } })
        expect(JSON.stringify(port.postMessage.mock.calls)).not.toContain('private-url-key')
    })
})
