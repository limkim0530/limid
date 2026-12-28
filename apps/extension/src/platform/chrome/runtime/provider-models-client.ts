import {
    PROVIDER_MODELS_PORT_V1, providerModelsDraftSchema, providerModelsRequestIdSchema, providerModelsWorkerMessageV1Schema,
    type ProviderModelsClientMessageV1, type ProviderModelsDraft, type ProviderModelsResult,
} from '@limid/contracts/provider-models'
import { RequestError } from './request-error'

export interface ProviderModelsClient {
    discover(connection: ProviderModelsDraft, options: { signal: AbortSignal }): Promise<ProviderModelsResult>
}

interface ModelsClientEvent<T> { addListener(listener: T): void; removeListener(listener: T): void }
export interface ProviderModelsClientPort {
    postMessage(message: ProviderModelsClientMessageV1): void
    disconnect(): void
    onMessage: ModelsClientEvent<(message: unknown) => void>
    onDisconnect: ModelsClientEvent<() => void>
}

export const MODELS_CLIENT_TIMEOUT_MS = 70_000

function modelsClientError(reason: string, code: 'CONFIG_INVALID' | 'CANCELLED' | 'NETWORK_FAILED' | 'REQUEST_TIMEOUT' = 'CONFIG_INVALID'): RequestError {
    return new RequestError({ code, reason, message: 'Could not get model IDs. You can try again or enter one manually.', retryable: code !== 'CANCELLED' })
}

/** No Port until an explicit call; every call owns its listeners, signal and timer. */
export function createProviderModelsClient(connect: (name: string) => ProviderModelsClientPort, options: { createId?: () => string } = {}): ProviderModelsClient {
    return {
        discover(connection, { signal }) {
            if (signal.aborted) return Promise.reject(modelsClientError('models-cancelled', 'CANCELLED'))
            const parsed = providerModelsDraftSchema.safeParse(connection)
            if (!parsed.success) return Promise.reject(modelsClientError('models-request-invalid'))
            const id = providerModelsRequestIdSchema.safeParse((options.createId ?? (() => crypto.randomUUID()))())
            if (!id.success) return Promise.reject(modelsClientError('models-request-invalid'))
            const requestId = id.data
            // Schema parsing has already copied and stripped every connection field.
            const snapshot = parsed.data
            return new Promise<ProviderModelsResult>((resolve, reject) => {
                let active = true
                let port: ProviderModelsClientPort | undefined
                let timer: ReturnType<typeof setTimeout> | undefined
                let cancelSent = false
                const cleanup = (): void => {
                    clearTimeout(timer)
                    signal.removeEventListener('abort', onAbort)
                    port?.onMessage.removeListener(onMessage)
                    port?.onDisconnect.removeListener(onDisconnect)
                }
                const settle = (result: ProviderModelsResult | RequestError, cancel = false): void => {
                    if (!active) return
                    active = false
                    cleanup()
                    if (cancel && port && !cancelSent) {
                        cancelSent = true
                        try { port.postMessage({ version: 1, type: 'provider-models.cancel', requestId }) } catch { /* best effort */ }
                    }
                    try { port?.disconnect() } catch { /* already closed */ }
                    if (result instanceof RequestError) reject(result)
                    else resolve({ modelIds: [...result.modelIds], truncated: result.truncated })
                }
                const onAbort = (): void => { settle(modelsClientError('models-cancelled', 'CANCELLED'), true) }
                const onDisconnect = (): void => { settle(modelsClientError('models-disconnected', 'NETWORK_FAILED'), true) }
                const onMessage = (raw: unknown): void => {
                    if (!active) return
                    if (typeof raw === 'object' && raw !== null && 'requestId' in raw && typeof raw.requestId === 'string' && raw.requestId !== requestId) return
                    const response = providerModelsWorkerMessageV1Schema.safeParse(raw)
                    if (!response.success || response.data.requestId !== requestId) {
                        settle(modelsClientError('models-response-invalid'), true)
                        return
                    }
                    if (response.data.type === 'provider-models.failed') settle(new RequestError(response.data.payload.error))
                    else settle(response.data.payload)
                }
                try {
                    port = connect(PROVIDER_MODELS_PORT_V1)
                    port.onMessage.addListener(onMessage)
                    port.onDisconnect.addListener(onDisconnect)
                    signal.addEventListener('abort', onAbort)
                    if (signal.aborted) { onAbort(); return }
                    timer = setTimeout(() => settle(modelsClientError('models-client-timeout', 'REQUEST_TIMEOUT'), true), MODELS_CLIENT_TIMEOUT_MS)
                    port.postMessage({ version: 1, type: 'provider-models.start', requestId, payload: { connection: snapshot } })
                } catch { settle(modelsClientError('models-disconnected', 'NETWORK_FAILED'), true) }
            })
        },
    }
}
