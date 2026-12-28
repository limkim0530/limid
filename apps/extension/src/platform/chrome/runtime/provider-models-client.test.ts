import type { ProviderModelsDraft } from '@limid/contracts/provider-models'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ControlledProviderModelsPort } from '../../../test-utils/provider-models-port'
import { createProviderModelsClient, MODELS_CLIENT_TIMEOUT_MS } from './provider-models-client'

const connection: ProviderModelsDraft = { protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'synthetic-key' }
const completed = (requestId = 'r-1') => ({ version: 1, type: 'provider-models.completed', requestId, payload: { modelIds: ['A', 'a'], truncated: false } })
let ports: ControlledProviderModelsPort[]
let connect: ReturnType<typeof vi.fn<(name: string) => ControlledProviderModelsPort>>
beforeEach(() => {
    vi.useFakeTimers()
    ports = []
    connect = vi.fn(() => { const port = new ControlledProviderModelsPort(); ports.push(port); return port })
})
afterEach(() => vi.useRealTimers())
const client = () => { let sequence = 0; return createProviderModelsClient(connect, { createId: () => `r-${++sequence}` }) }
const clear = (port: ControlledProviderModelsPort) => {
    expect(port.messages.size).toBe(0); expect(port.disconnects.size).toBe(0)
    expect(port.onMessage.removeListener).toHaveBeenCalledWith(port.addedMessages[0])
    expect(port.onDisconnect.removeListener).toHaveBeenCalledWith(port.addedDisconnects[0])
    expect(vi.getTimerCount()).toBe(0)
}

describe('Chrome provider model discovery client ownership', () => {
    it('opens no Port before discovery, freezes four fields and returns an independent whitelist', async () => {
        const service = client(); expect(connect).not.toHaveBeenCalled()
        const input = { ...connection, name: 'unsaved', models: ['ignored'] }
        const abort = new AbortController()
        const pending = service.discover(input, { signal: abort.signal })
        input.apiKey = 'later-private-key'; input.baseUrl = 'https://elsewhere.invalid'
        const port = ports[0]!
        expect(connect).toHaveBeenCalledWith('provider-models.v1')
        expect(port.postMessage.mock.calls[0]?.[0]).toEqual({ version: 1, type: 'provider-models.start', requestId: 'r-1', payload: { connection } })
        const raw = { ...completed(), internal: true, payload: { ...completed().payload, capabilities: 'ignored' } }
        port.emit(raw); raw.payload.modelIds[0] = 'later-value'
        const result = await pending
        expect(result).toEqual({ modelIds: ['A', 'a'], truncated: false }); expect(result.modelIds).not.toBe(raw.payload.modelIds)
        expect(port.disconnect).toHaveBeenCalledTimes(1); clear(port)
        abort.abort(); expect(port.postMessage).toHaveBeenCalledTimes(1)
    })
    it('rejects an already-aborted signal without opening a Port', async () => {
        const abort = new AbortController(); abort.abort()
        await expect(client().discover(connection, { signal: abort.signal })).rejects.toMatchObject({ error: { code: 'CANCELLED' } })
        expect(connect).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
    })
    it('rejects invalid current connection data before connecting', async () => {
        await expect(client().discover({ ...connection, apiKey: 'bad\r\n' }, { signal: new AbortController().signal })).rejects.toMatchObject({ error: { reason: 'models-request-invalid' } })
        expect(connect).not.toHaveBeenCalled()
    })
    it('ignores another request ID and accepts this Port’s complete empty result', async () => {
        const pending = client().discover(connection, { signal: new AbortController().signal })
        const port = ports[0]!
        port.emit({ ...completed('other'), version: 99 })
        expect(port.disconnect).not.toHaveBeenCalled()
        port.emit({ ...completed(), payload: { modelIds: [], truncated: false } })
        expect(await pending).toEqual({ modelIds: [], truncated: false }); clear(port)
    })
    it.each([
        null, {}, { ...completed(), version: 2 }, { ...completed(), type: 'translation.completed' },
        { ...completed(), payload: { modelIds: ['a'] } }, { ...completed(), payload: { modelIds: ['a', 'a'], truncated: false } },
        { ...completed(), payload: { modelIds: [' bad'], truncated: true } }, { ...completed(), payload: { modelIds: [], truncated: null } },
        { version: 1, type: 'provider-models.failed', requestId: 'r-1', payload: { error: { code: 'NETWORK_FAILED', message: 'private' } } },
        { version: 1, type: 'provider-models.failed', requestId: 'r-1', payload: { error: { code: 'INTERNAL', message: 'private', retryable: true } } },
    ])('safely fails malformed matching terminal %j, cancels at most once and symmetrically cleans', async raw => {
        const pending = client().discover(connection, { signal: new AbortController().signal })
        const port = ports[0]!
        port.postMessage.mockImplementation(message => { if ((message as { type: string }).type === 'provider-models.cancel') port.emit(completed()) })
        port.emit(raw)
        await expect(pending).rejects.toMatchObject({ error: { code: 'CONFIG_INVALID', reason: 'models-response-invalid' } })
        expect(port.postMessage.mock.calls.map(call => (call[0] as { type: string }).type)).toEqual(['provider-models.start', 'provider-models.cancel'])
        expect(port.disconnect).toHaveBeenCalledTimes(1); clear(port)
        port.addedMessages[0]?.(completed()); port.addedDisconnects[0]?.()
        expect(port.disconnect).toHaveBeenCalledTimes(1)
    })
    it('accepts a complete safe failure without exposing unknown causes', async () => {
        const pending = client().discover(connection, { signal: new AbortController().signal }); const port = ports[0]!
        port.emit({ version: 1, type: 'provider-models.failed', requestId: 'r-1', payload: { error: { code: 'RATE_LIMITED', message: 'Safe', retryable: true, retryAfter: 0, status: 429, reason: 'models-rate-limited', cause: 'private' } } })
        await expect(pending).rejects.toMatchObject({ error: { code: 'RATE_LIMITED', retryAfter: 0, status: 429 } })
        try { await pending } catch (error) { expect(error).not.toHaveProperty('error.cause') }
        expect(port.postMessage).toHaveBeenCalledTimes(1); expect(port.disconnect).toHaveBeenCalledTimes(1); clear(port)
    })
    it('abort retires before synchronous cancel reentry and never waits for the Worker', async () => {
        const abort = new AbortController(); const pending = client().discover(connection, { signal: abort.signal }); const port = ports[0]!
        port.postMessage.mockImplementation(message => { if ((message as { type: string }).type === 'provider-models.cancel') port.addedMessages[0]?.(completed()) })
        abort.abort(new Error('private-cause'))
        await expect(pending).rejects.toMatchObject({ error: { code: 'CANCELLED', reason: 'models-cancelled' } })
        clear(port); expect(port.postMessage).toHaveBeenCalledTimes(2); expect(port.disconnect).toHaveBeenCalledTimes(1)
    })
    it.each(['disconnect', 'timeout'])('%s fails once without reconnect or replay', async event => {
        const pending = client().discover(connection, { signal: new AbortController().signal }); const port = ports[0]!
        const rejected = expect(pending).rejects.toMatchObject({ error: { reason: event === 'disconnect' ? 'models-disconnected' : 'models-client-timeout' } })
        if (event === 'disconnect') port.emitDisconnect()
        else await vi.advanceTimersByTimeAsync(MODELS_CLIENT_TIMEOUT_MS)
        await rejected; clear(port)
        await vi.advanceTimersByTimeAsync(MODELS_CLIENT_TIMEOUT_MS)
        expect(connect).toHaveBeenCalledTimes(1); expect(port.postMessage).toHaveBeenCalledTimes(2)
    })
    it('owns separate Ports for overlapping attempts and rejects late callbacks from a retired Port', async () => {
        const service = client(); const firstAbort = new AbortController()
        const first = service.discover(connection, { signal: firstAbort.signal })
        const second = service.discover({ ...connection, apiKey: 'new-key' }, { signal: new AbortController().signal })
        firstAbort.abort(); await expect(first).rejects.toMatchObject({ error: { code: 'CANCELLED' } })
        ports[0]!.addedMessages[0]?.(completed('r-1')); ports[0]!.addedDisconnects[0]?.()
        expect(ports[1]!.disconnect).not.toHaveBeenCalled()
        ports[1]!.emit(completed('r-2')); expect(await second).toEqual({ modelIds: ['A', 'a'], truncated: false })
        expect(connect).toHaveBeenCalledTimes(2); clear(ports[1]!)
    })
    it('a synchronous connect/post failure receives safe cleanup', async () => {
        connect.mockImplementation(() => { throw new Error('private-url') })
        await expect(client().discover(connection, { signal: new AbortController().signal })).rejects.toMatchObject({ error: { reason: 'models-disconnected' } })
        expect(vi.getTimerCount()).toBe(0)
        const port = new ControlledProviderModelsPort(); connect.mockReturnValue(port)
        port.postMessage.mockImplementation(() => { throw new Error('private-frame') })
        await expect(client().discover(connection, { signal: new AbortController().signal })).rejects.toMatchObject({ error: { reason: 'models-disconnected' } })
        clear(port); expect(port.disconnect).toHaveBeenCalledTimes(1)
    })
})
