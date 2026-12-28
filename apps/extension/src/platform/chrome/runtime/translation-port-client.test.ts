import { describe, expect, it, vi } from 'vitest'
import { HISTORY_WARNINGS, OUTPUT_RENDERING_FORMATS, type OutputRenderingFormat, type TranslationResolution } from '@limid/contracts'
import { createTranslationPortClient, TRANSLATION_HISTORY_WARNINGS, TRANSLATION_OUTPUT_RENDERING_FORMATS, type PortLike } from './translation-port-client'

class FakeClientPort implements PortLike {
    sent: unknown[] = []
    disconnected = false
    private messageListeners = new Set<(m: unknown) => void>()
    private disconnectListeners = new Set<() => void>()
    postMessage(message: unknown): void {
        if (this.disconnected) {
            throw new Error('disconnected')
        }
        this.sent.push(message)
    }
    disconnect(): void {
        this.disconnected = true
    }
    onMessage = {
        addListener: (cb: (m: unknown) => void) => this.messageListeners.add(cb),
        removeListener: (cb: (m: unknown) => void) => this.messageListeners.delete(cb),
    }
    onDisconnect = {
        addListener: (cb: () => void) => this.disconnectListeners.add(cb),
        removeListener: (cb: () => void) => this.disconnectListeners.delete(cb),
    }
    emit(message: unknown): void {
        for (const cb of this.messageListeners) {
            cb(message)
        }
    }
    dropFromWorker(): void {
        this.disconnected = true
        for (const cb of this.disconnectListeners) {
            cb()
        }
    }
}

function setup() {
    const port = new FakeClientPort()
    let counter = 0
    const client = createTranslationPortClient({ connect: () => port, createRequestId: () => `req-${++counter}` })
    const handlers = {
        onResolved: vi.fn<(resolution: TranslationResolution) => void>(),
        onStarted: vi.fn(),
        onDelta: vi.fn(),
        onCompleted: vi.fn(),
        onFailed: vi.fn(),
        onCancelled: vi.fn(),
    }
    return { port, client, handlers }
}

const payload = { text: 'hi', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' }
const resolvedMessage = (requestId = 'req-1', outputRenderingFormat: OutputRenderingFormat = 'inherit') => ({ version: 1, type: 'translation.resolved', requestId, payload: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' }, providerId: 'p', modelId: 'm', actionId: 'translate', outputRenderingFormat, effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] } })

describe('createTranslationPortClient', () => {
    it('copies only the two offsets before sending and cannot be changed by the caller', () => {
        const { port, client, handlers } = setup()
        const value = { ...payload, text: 'The bank is open.', actionId: 'translate', contextualLookup: { start: 4, end: 8, secret: 'stripped' }, prompt: 'stripped' }
        client.start(value, handlers)
        value.contextualLookup.end = 9
        expect(port.sent).toEqual([{ version: 1, type: 'translation.start', requestId: 'req-1', payload: { ...payload, text: 'The bank is open.', actionId: 'translate', contextualLookup: { start: 4, end: 8 } } }])
    })
    it('keeps its type-only history warning mirror equal to Contracts', () => {
        expect(TRANSLATION_HISTORY_WARNINGS).toEqual(HISTORY_WARNINGS)
    })
    it.each(HISTORY_WARNINGS)('forwards the closed %s warning while preserving successful output', (historyWarning) => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit(resolvedMessage())
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-1', payload: { text: 'usable', historyWarning, usage: { outputTokens: 1 }, truncated: true } })
        expect(handlers.onCompleted).toHaveBeenCalledWith({ text: 'usable', historyWarning, usage: { outputTokens: 1 }, truncated: true })
    })
    it.each(['unknown', true, 1, null])('ignores unknown history warning %s', (historyWarning) => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit(resolvedMessage())
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-1', payload: { text: 'usable', historyWarning } })
        expect(handlers.onCompleted).toHaveBeenCalledWith({ text: 'usable' })
    })
    it('does not attach a warning to a saved id', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit(resolvedMessage())
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-1', payload: { text: 'saved', historyId: 'h1', historyWarning: 'history-failed' } })
        expect(handlers.onCompleted).toHaveBeenCalledWith({ text: 'saved', historyId: 'h1' })
    })
    it('sends a v1 start message with only the allowed fields', () => {
        const { port, client, handlers } = setup()
        const handle = client.start(payload, handlers)
        expect(handle.requestId).toBe('req-1')
        expect(port.sent).toEqual([{ version: 1, type: 'translation.start', requestId: 'req-1', payload }])
    })

    it('sends a connection test with the given provider and routes and cancels it like a translation', () => {
        const { port, client, handlers } = setup()
        const provider = { id: 'p', name: 'Draft', protocol: 'openai-chat' as const, dialect: 'custom' as const, baseUrl: 'https://draft.example.com/v1', apiKey: 'sk-draft', defaultModelId: 'm', models: [{ id: 'm', generationPreferences: { reasoning: { mode: 'provider-default' as const } } }] }
        const handle = client.test(provider, handlers)
        expect(port.sent).toEqual([{ version: 1, type: 'translation.test', requestId: 'req-1', payload: { provider } }])
        handle.cancel()
        expect(port.sent.at(-1)).toEqual({ version: 1, type: 'translation.cancel', requestId: 'req-1' })
        port.emit({ version: 1, type: 'translation.cancelled', requestId: 'req-1' })
        expect(handlers.onCancelled).toHaveBeenCalledTimes(1)
    })

    it('routes worker events to the matching request and drops stale ones', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit({ version: 1, type: 'translation.started', requestId: 'req-1' })
        port.emit(resolvedMessage())
        port.emit({ version: 1, type: 'translation.delta', requestId: 'req-1', payload: { text: '你' } })
        port.emit({ version: 1, type: 'translation.delta', requestId: 'stale', payload: { text: 'nope' } })
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-1', payload: { text: '你', usage: { outputTokens: 1 } } })
        port.emit({ version: 1, type: 'translation.delta', requestId: 'req-1', payload: { text: 'late' } })
        expect(handlers.onStarted).toHaveBeenCalledTimes(1)
        expect(handlers.onDelta).toHaveBeenCalledTimes(1)
        expect(handlers.onDelta).toHaveBeenCalledWith('你')
        expect(handlers.onCompleted).toHaveBeenCalledWith({ text: '你', usage: { outputTokens: 1 } })
    })

    it('forwards historyId and the truncated flag only when present', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit(resolvedMessage())
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-1', payload: { text: 'a', historyId: 'h1', truncated: true } })
        expect(handlers.onCompleted).toHaveBeenCalledWith({ text: 'a', historyId: 'h1', truncated: true })
        client.start(payload, handlers)
        port.emit(resolvedMessage('req-2'))
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-2', payload: { text: 'b' } })
        expect(handlers.onCompleted).toHaveBeenLastCalledWith({ text: 'b' })
    })

    it('ignores malformed worker messages', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit(null)
        port.emit({ version: 2, type: 'translation.delta', requestId: 'req-1', payload: { text: 'x' } })
        port.emit({ version: 1, type: 'translation.evil', requestId: 'req-1' })
        expect(handlers.onDelta).not.toHaveBeenCalled()
    })

    it('cancel posts a cancel message once and is a no-op after completion', () => {
        const { port, client, handlers } = setup()
        const handle = client.start(payload, handlers)
        handle.cancel()
        expect(port.sent.at(-1)).toEqual({ version: 1, type: 'translation.cancel', requestId: 'req-1' })
        port.emit({ version: 1, type: 'translation.cancelled', requestId: 'req-1' })
        expect(handlers.onCancelled).toHaveBeenCalledTimes(1)
        handle.cancel()
        expect(port.sent.length).toBe(2)
    })

    it('worker disconnect fails pending requests with a retryable error and reconnects on next start', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.dropFromWorker()
        expect(handlers.onFailed).toHaveBeenCalledWith(expect.objectContaining({ code: 'STREAM_INTERRUPTED', retryable: true }))
        // next start reconnects (fresh port from connect())
        port.disconnected = false
        client.start(payload, handlers)
        expect(port.sent.at(-1)).toMatchObject({ type: 'translation.start', requestId: 'req-2' })
    })

    it('dispose disconnects the port', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        client.dispose()
        expect(port.disconnected).toBe(true)
    })
})

describe('current result source gate', () => {
    it('keeps the type-only format mirror equal to the leaf Contracts enum', () => {
        expect(TRANSLATION_OUTPUT_RENDERING_FORMATS).toEqual(OUTPUT_RENDERING_FORMATS)
    })
    it.each(OUTPUT_RENDERING_FORMATS)('allows started first and retains the first %s source', format => {
        const { port, client, handlers } = setup()
        client.start({ ...payload, outputRenderingFormat: 'forged' } as typeof payload, handlers)
        expect(port.sent[0]).not.toHaveProperty('payload.outputRenderingFormat')
        port.emit({ version: 1, type: 'translation.started', requestId: 'req-1' })
        port.emit(resolvedMessage('req-1', format))
        port.emit(resolvedMessage('req-1', format))
        port.emit({ version: 1, type: 'translation.delta', requestId: 'req-1', payload: { text: '**raw**' } })
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-1', payload: { text: '**raw**' } })
        expect(handlers.onResolved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outputRenderingFormat: format }))
        expect(handlers.onDelta).toHaveBeenCalledExactlyOnceWith('**raw**')
        expect(handlers.onCompleted).toHaveBeenCalledExactlyOnceWith({ text: '**raw**' })
        expect(handlers.onFailed).not.toHaveBeenCalled()
        expect(port.sent).toHaveLength(1)
    })
    it.each([undefined, null, '', 'Text', 'text ', 'latex', false, true, 0, {}, []])('safely retires an invalid resolved format %j once', outputRenderingFormat => {
        const { port, client, handlers } = setup()
        const handle = client.start(payload, handlers)
        const message = resolvedMessage()
        port.emit({ ...message, payload: { ...message.payload, outputRenderingFormat, secret: 'do-not-expose' } })
        port.emit(message)
        port.emit({ version: 1, type: 'translation.delta', requestId: handle.requestId, payload: { text: 'late' } })
        port.emit({ version: 1, type: 'translation.completed', requestId: handle.requestId, payload: { text: 'late' } })
        port.emit({ version: 1, type: 'translation.failed', requestId: handle.requestId, payload: { error: { code: 'NETWORK_FAILED', message: 'late', retryable: true } } })
        handle.cancel()
        expect(handlers.onResolved).not.toHaveBeenCalled()
        expect(handlers.onDelta).not.toHaveBeenCalled()
        expect(handlers.onCompleted).not.toHaveBeenCalled()
        expect(handlers.onFailed).toHaveBeenCalledExactlyOnceWith({ code: 'STREAM_INTERRUPTED', message: 'The response could not be read. Please try again.', retryable: true, reason: 'stream-message-invalid' })
        expect(JSON.stringify(handlers.onFailed.mock.calls)).not.toContain('do-not-expose')
        expect(port.sent).toEqual([expect.objectContaining({ type: 'translation.start' }), { version: 1, type: 'translation.cancel', requestId: handle.requestId }])
    })
    it.each([undefined, null, 1, []])('rejects a malformed resolved payload %j without throwing', payload => {
        const { port, client, handlers } = setup()
        client.start({ text: 'hi', sourceLanguage: 'auto', targetLanguage: 'ja' }, handlers)
        expect(() => port.emit({ version: 1, type: 'translation.resolved', requestId: 'req-1', payload })).not.toThrow()
        expect(handlers.onFailed).toHaveBeenCalledTimes(1)
    })
    it('rejects the actually missing field and retires before its cancel can synchronously answer', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        const message = resolvedMessage()
        Reflect.deleteProperty(message.payload, 'outputRenderingFormat')
        const post = port.postMessage.bind(port)
        vi.spyOn(port, 'postMessage').mockImplementation(raw => {
            post(raw)
            port.emit({ version: 1, type: 'translation.completed', requestId: 'req-1', payload: { text: 'reentrant' } })
        })
        port.emit(message)
        expect(handlers.onFailed).toHaveBeenCalledTimes(1)
        expect(handlers.onCompleted).not.toHaveBeenCalled()
        expect(port.sent).toHaveLength(2)
    })
    it.each(['translation.delta', 'translation.completed'])('interrupts %s before a valid resolution', type => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit({ version: 1, type: 'translation.started', requestId: 'req-1' })
        port.emit({ version: 1, type, requestId: 'req-1', payload: { text: 'missing source' } })
        expect(handlers.onFailed).toHaveBeenCalledTimes(1)
        expect(handlers.onDelta).not.toHaveBeenCalled()
        expect(handlers.onCompleted).not.toHaveBeenCalled()
        expect(port.sent.at(-1)).toEqual({ version: 1, type: 'translation.cancel', requestId: 'req-1' })
    })
    it.each(OUTPUT_RENDERING_FORMATS)('does not let caller mutation replace the captured %s source', format => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        const message = resolvedMessage('req-1', format)
        port.emit(message)
        const other = format === 'text' ? 'markdown' : 'text'
        message.payload.outputRenderingFormat = other
        expect(handlers.onResolved.mock.calls[0]![0].outputRenderingFormat).toBe(format)
        port.emit(resolvedMessage('req-1', format))
        expect(handlers.onResolved).toHaveBeenCalledTimes(1)
        port.emit(message)
        expect(handlers.onFailed).toHaveBeenCalledTimes(1)
        port.emit(resolvedMessage('req-1', format))
        expect(handlers.onResolved).toHaveBeenCalledTimes(1)
    })
    it('still fails safely if best-effort cancel throws, and keeps another active request independent', () => {
        const { port, client, handlers } = setup()
        const other = { ...handlers, onResolved: vi.fn<(resolution: TranslationResolution) => void>(), onCompleted: vi.fn(), onFailed: vi.fn() }
        client.start(payload, handlers)
        client.start(payload, other)
        vi.spyOn(port, 'postMessage').mockImplementation(() => { throw new Error('private payload') })
        port.emit({ ...resolvedMessage(), payload: null })
        port.emit(resolvedMessage('req-2', 'markdown'))
        port.emit({ version: 1, type: 'translation.completed', requestId: 'req-2', payload: { text: 'valid other' } })
        expect(handlers.onFailed).toHaveBeenCalledTimes(1)
        expect(other.onFailed).not.toHaveBeenCalled()
        expect(other.onCompleted).toHaveBeenCalledExactlyOnceWith({ text: 'valid other' })
        expect(JSON.stringify(handlers.onFailed.mock.calls)).not.toContain('private payload')
    })
    it.each(['translation.cancelled', 'translation.failed'] as const)('allows %s before source and ignores late resolution after it', type => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit({ version: 1, type, requestId: 'req-1', payload: { error: { code: 'NETWORK_FAILED', message: 'Safe failure', retryable: true } } })
        port.emit(resolvedMessage())
        expect(handlers.onResolved).not.toHaveBeenCalled()
        expect(port.sent).toHaveLength(1)
    })
    it('drops old source after disconnect and dispose while a new attempt can resolve independently', () => {
        const { port, client, handlers } = setup()
        client.start(payload, handlers)
        port.emit(resolvedMessage('req-1', 'text'))
        port.dropFromWorker()
        port.disconnected = false
        client.start(payload, handlers)
        port.emit(resolvedMessage('req-1', 'markdown'))
        port.emit(resolvedMessage('req-2', 'inherit'))
        expect(handlers.onResolved.mock.calls.map(([value]) => value.outputRenderingFormat)).toEqual(['text', 'inherit'])
        client.dispose()
        port.emit(resolvedMessage('req-2', 'markdown'))
        expect(handlers.onResolved).toHaveBeenCalledTimes(2)
    })
})
