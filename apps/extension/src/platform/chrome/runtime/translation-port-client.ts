import type { HistoryWarning, OutputRenderingFormat, ProviderSettings, PublicError, TokenUsage, TranslationClientMessageV1, TranslationLanguage, TranslationResolution, TranslationStartMessageV1, TranslationWorkerMessageV1 } from '@limid/contracts'

/**
 * Content-side client for the `translation.v1` port.
 *
 * Deliberately avoids importing the zod schemas: the Content Kernel has a
 * tight bundle budget and the worker is a trusted sender, so a structural
 * guard is enough here. Client -> worker messages are validated by the
 * worker with the full schema.
 */

export const TRANSLATION_PORT_NAME = 'translation.v1'
/** Mirrors Contracts without pulling its schemas into the Quick UI; tests compare the two lists. */
export const TRANSLATION_HISTORY_WARNINGS = ['history-capacity', 'history-failed'] as const satisfies readonly HistoryWarning[]
export const TRANSLATION_OUTPUT_RENDERING_FORMATS = ['inherit', 'text', 'markdown'] as const satisfies readonly OutputRenderingFormat[]

export interface PortLike {
    postMessage(message: TranslationClientMessageV1): void
    disconnect(): void
    onMessage: {
        addListener(callback: (message: unknown) => void): void
        removeListener(callback: (message: unknown) => void): void
    }
    onDisconnect: {
        addListener(callback: () => void): void
        removeListener(callback: () => void): void
    }
}

export interface TranslationStreamHandlers {
    onResolved?: (resolution: TranslationResolution) => void
    onStarted?: () => void
    onDelta: (text: string) => void
    /** `historyId` is present when the worker stored the translation in history; `truncated` when the model hit its output limit. */
    onCompleted: (result: TranslationCompletion) => void
    onFailed: (error: PublicError) => void
    onCancelled: () => void
}

export interface TranslationCompletion {
    text: string
    usage?: TokenUsage
    historyId?: string
    historyWarning?: HistoryWarning
    truncated?: true
}

export interface TranslationStreamHandle {
    requestId: string
    cancel(): void
}

export interface TranslationPortClient {
    start(
        payload: TranslationStartMessageV1['payload'],
        handlers: TranslationStreamHandlers
    ): TranslationStreamHandle
    /** Disconnect the port; the worker aborts every request on it. */
    dispose(): void
}

/** Options only: the worker refuses a test from any other page. */
export interface ConnectionTestClient {
    /** `provider` carries just the tested model. */
    test(provider: ProviderSettings, handlers: TranslationStreamHandlers): TranslationStreamHandle
    dispose(): void
}

export interface TranslationPortClientOptions {
    connect: () => PortLike
    createRequestId?: () => string
}

export function createTranslationPortClient(options: TranslationPortClientOptions): TranslationPortClient & ConnectionTestClient {
    const createRequestId = options.createRequestId ?? defaultRequestId
    let port: PortLike | undefined
    const active = new Map<string, { handlers: TranslationStreamHandlers; format?: OutputRenderingFormat }>()

    const interruptInvalidMessage = (requestId: string, handlers: TranslationStreamHandlers): void => {
        active.delete(requestId)
        try { port?.postMessage({ version: 1, type: 'translation.cancel', requestId }) } catch { /* best effort after retiring this request */ }
        handlers.onFailed({ code: 'STREAM_INTERRUPTED', message: 'The response could not be read. Please try again.', retryable: true, reason: 'stream-message-invalid' })
    }

    const onMessage = (raw: unknown): void => {
        const message = asWorkerMessage(raw)
        if (!message) {
            return
        }
        const request = active.get(message.requestId)
        if (!request) {
            return // stale or unknown request: drop
        }
        const { handlers } = request
        if ((message.type === 'translation.delta' || message.type === 'translation.completed') && request.format === undefined) {
            interruptInvalidMessage(message.requestId, handlers)
            return
        }
        switch (message.type) {
            case 'translation.resolved': {
                const format = readOutputRenderingFormat(message.payload)
                const language = readResultLanguage(message.payload?.language)
                if (format === undefined || language === undefined || (request.format !== undefined && request.format !== format)) {
                    interruptInvalidMessage(message.requestId, handlers)
                    return
                }
                if (request.format !== undefined) return
                request.format = format
                handlers.onResolved?.({ ...message.payload, language, outputRenderingFormat: format })
                break
            }
            case 'translation.started':
                handlers.onStarted?.()
                break
            case 'translation.delta':
                handlers.onDelta(message.payload.text)
                break
            case 'translation.completed': {
                const historyWarning = message.payload.historyId === undefined ? TRANSLATION_HISTORY_WARNINGS.find((code) => code === message.payload.historyWarning) : undefined
                active.delete(message.requestId)
                handlers.onCompleted({
                    text: message.payload.text,
                    ...(message.payload.usage ? { usage: message.payload.usage } : {}),
                    ...(message.payload.historyId !== undefined ? { historyId: message.payload.historyId } : {}),
                    ...(historyWarning ? { historyWarning } : {}),
                    ...(message.payload.truncated ? { truncated: true } : {}),
                })
                break
            }
            case 'translation.failed':
                active.delete(message.requestId)
                handlers.onFailed(message.payload.error)
                break
            case 'translation.cancelled':
                active.delete(message.requestId)
                handlers.onCancelled()
                break
        }
    }

    const onDisconnect = (): void => {
        port = undefined
        const pending = [...active.values()]
        active.clear()
        for (const { handlers } of pending) {
            handlers.onFailed({
                code: 'STREAM_INTERRUPTED',
                message: 'Lost the connection to the extension. Please try again.',
                retryable: true,
                reason: 'port-lost',
            })
        }
    }

    const ensurePort = (): PortLike => {
        if (port) {
            return port
        }
        const next = options.connect()
        next.onMessage.addListener(onMessage)
        next.onDisconnect.addListener(onDisconnect)
        port = next
        return next
    }

    const send = (request: ClientRequest, handlers: TranslationStreamHandlers): TranslationStreamHandle => {
        const requestId = createRequestId()
        active.set(requestId, { handlers })
        try {
            ensurePort().postMessage({ version: 1, requestId, ...request })
        } catch {
            active.delete(requestId)
            port = undefined
            handlers.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Could not reach the extension. Please try again.', retryable: true, reason: 'port-lost' })
        }
        return {
            requestId,
            cancel: () => {
                if (!active.has(requestId) || !port) {
                    return
                }
                try {
                    port.postMessage({ version: 1, type: 'translation.cancel', requestId })
                } catch {
                    /* port gone; disconnect handler will fire */
                }
            },
        }
    }

    return {
        test: (provider, handlers) => send({ type: 'translation.test', payload: { provider } }, handlers),
        start(payload, handlers) {
            return send({
                type: 'translation.start',
                payload: {
                    text: payload.text,
                    sourceLanguage: payload.sourceLanguage,
                    targetLanguage: payload.targetLanguage,
                    ...(payload.targetLanguage === 'auto' && payload.autoTargets ? { autoTargets: { first: payload.autoTargets.first, second: payload.autoTargets.second } } : {}),
                    ...(payload.wordLookup !== undefined && payload.lookupSourceLanguage ? { lookupSourceLanguage: payload.lookupSourceLanguage } : {}),
                    ...(payload.providerId === undefined ? {} : { providerId: payload.providerId }),
                    ...(payload.modelId === undefined ? {} : { modelId: payload.modelId }),
                    ...(payload.actionId === undefined ? {} : { actionId: payload.actionId }),
                    ...(payload.contextualLookup === undefined ? {} : { contextualLookup: { start: payload.contextualLookup.start, end: payload.contextualLookup.end } }),
                    ...(payload.wordLookup === undefined ? {} : { wordLookup: payload.wordLookup }),
                    ...(payload.settingsRevision === undefined ? {} : { settingsRevision: payload.settingsRevision }),
                    ...(payload.forceRefresh === true ? { forceRefresh: true } : {}),
                },
            }, handlers)
        },
        dispose() {
            const p = port
            port = undefined
            active.clear()
            if (p) {
                p.onMessage.removeListener(onMessage)
                p.onDisconnect.removeListener(onDisconnect)
                try {
                    p.disconnect()
                } catch {
                    /* already disconnected */
                }
            }
        },
    }
}

type ClientRequest = { [T in TranslationClientMessageV1 as T['type']]: Pick<T, 'type'> & (T extends { payload: infer P } ? { payload: P } : unknown) }['translation.start' | 'translation.test']

const WORKER_TYPES = new Set([
    'translation.resolved',
    'translation.started',
    'translation.delta',
    'translation.completed',
    'translation.failed',
    'translation.cancelled',
])

/** Mirrors the small leaf contract without importing runtime schemas into page bundles. */
function readResultLanguage(raw: unknown): TranslationLanguage | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
    const value = raw as TranslationLanguage
    const specific = (code: unknown): code is string => typeof code === 'string' && code.length <= 35 && code !== 'und' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code)
    if (!specific(value.targetLanguage) || !['explicit', 'detected', 'context', 'assumed', 'unknown'].includes(value.sourceKind)
        || (value.sourceKind === 'unknown' ? value.sourceLanguage !== undefined : !specific(value.sourceLanguage))
        || (value.reason !== undefined && !['ambiguous', 'detection-failed'].includes(value.reason))) return undefined
    return { targetLanguage: value.targetLanguage, sourceKind: value.sourceKind,
        ...(value.sourceLanguage ? { sourceLanguage: value.sourceLanguage } : {}), ...(value.reason ? { reason: value.reason } : {}) }
}

function readOutputRenderingFormat(payload: unknown): OutputRenderingFormat | undefined {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined
    const format = (payload as { outputRenderingFormat?: unknown }).outputRenderingFormat
    return TRANSLATION_OUTPUT_RENDERING_FORMATS.find((value) => value === format)
}

function asWorkerMessage(raw: unknown): TranslationWorkerMessageV1 | undefined {
    if (typeof raw !== 'object' || raw === null) {
        return undefined
    }
    const candidate = raw as { version?: unknown; type?: unknown; requestId?: unknown }
    if (candidate.version !== 1 || typeof candidate.type !== 'string' || !WORKER_TYPES.has(candidate.type) || typeof candidate.requestId !== 'string') {
        return undefined
    }
    return raw as TranslationWorkerMessageV1
}

// randomUUID requires a secure context; the page UI also supports HTTP pages.
function defaultRequestId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID()
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
