import {
    PROVIDER_MODELS_PORT_V1, providerModelsClientMessageV1Schema, providerModelsRequestIdSchema,
    type ProviderModelsDraft, type ProviderModelsWorkerMessageV1,
} from '@limid/contracts/provider-models'
import { TranslationError } from '@limid/core'
import { discoverProviderModels, type FetchLike } from '@limid/provider-clients/models'
import type { DiagnosticLogger } from './diagnostics'
import { isExtensionPage, type MessageSenderInfo } from './management-handler'

interface ModelsPortEvent<T> { addListener(listener: T): void; removeListener(listener: T): void }
export interface ProviderModelsPortLike {
    name: string
    sender?: MessageSenderInfo | undefined
    postMessage(message: ProviderModelsWorkerMessageV1): void
    disconnect(): void
    onMessage: ModelsPortEvent<(message: unknown) => void>
    onDisconnect: ModelsPortEvent<() => void>
}

export interface ProviderModelsHandlerDeps {
    extensionId: string
    fetch: FetchLike
    log?: DiagnosticLogger
    idleTimeoutMs?: number
    maxDurationMs?: number
}

export const MODELS_IDLE_TIMEOUT_MS = 15_000
export const MODELS_MAX_DURATION_MS = 60_000
export const MODELS_MAX_IN_FLIGHT = 4

/** One factory per Worker, so unsettled tasks share four slots, without a queue. */
export function createProviderModelsHandler(deps: ProviderModelsHandlerDeps) {
    let inFlight = 0
    return (port: ProviderModelsPortLike): void => {
        if (port.name !== PROVIDER_MODELS_PORT_V1 || !port.sender || !isExtensionPage(port.sender, deps.extensionId, 'options.html')) {
            port.disconnect()
            return
        }
        let current = true
        let started = false
        let requestId: string | undefined
        let controller: AbortController | undefined
        let idleTimer: ReturnType<typeof setTimeout> | undefined
        let totalTimer: ReturnType<typeof setTimeout> | undefined

        const retire = (reason?: TranslationError): void => {
            current = false
            clearTimeout(idleTimer)
            clearTimeout(totalTimer)
            port.onMessage.removeListener(onMessage)
            port.onDisconnect.removeListener(onDisconnect)
            if (reason) controller?.abort(reason)
        }
        const terminal = (message: ProviderModelsWorkerMessageV1, reason?: TranslationError): void => {
            if (!current) return
            // Retire before postMessage: a synchronous cancel or disconnect cannot publish twice.
            retire(reason)
            try { port.postMessage(message) } catch { /* closed port; no raw frame or connection diagnostics */ }
        }
        const cancelError = (): TranslationError => new TranslationError('CANCELLED', 'Model discovery was cancelled.', { reason: 'models-cancelled' })
        const close = (): void => { retire(cancelError()); try { port.disconnect() } catch { /* already closed */ } }
        const onDisconnect = (): void => { retire(cancelError()) }
        const ensureCurrent = (): void => {
            if (!current || controller?.signal.aborted) throw cancelError()
        }
        const fail = (error: TranslationError): void => {
            if (requestId === undefined || !current) return
            const publicError = error.toPublicError()
            terminal({ version: 1, type: 'provider-models.failed', requestId, payload: { error: publicError } }, error)
            deps.log?.({ event: 'provider-models.failed', error: publicError })
        }
        const timeout = (reason: 'models-timeout-idle' | 'models-timeout-total'): void => {
            fail(new TranslationError('REQUEST_TIMEOUT', 'Getting the model list took too long. You can try again or enter a model ID manually.', { reason }))
        }
        const touch = (): void => {
            if (!current) return
            clearTimeout(idleTimer)
            idleTimer = setTimeout(() => timeout('models-timeout-idle'), deps.idleTimeoutMs ?? MODELS_IDLE_TIMEOUT_MS)
        }
        const run = async (connection: ProviderModelsDraft, id: string, signal: AbortSignal): Promise<void> => {
            try {
                const currentFetch: FetchLike = async (input, init) => {
                    ensureCurrent()
                    // Idle covers each HTTP page; the total deadline covers the whole discovery.
                    touch()
                    return deps.fetch(input, init)
                }
                const result = await discoverProviderModels(connection, currentFetch, { signal, onActivity: touch })
                ensureCurrent()
                terminal({ version: 1, type: 'provider-models.completed', requestId: id, payload: result })
            } catch (error) {
                if (!current) return
                fail(error instanceof TranslationError ? error : new TranslationError('UNKNOWN', 'Could not get model IDs. You can try again or enter one manually.', { reason: 'models-discovery-failed' }))
            } finally {
                // Logical retirement does not release an unresolved fetch/body promise.
                inFlight -= 1
                clearTimeout(idleTimer)
                clearTimeout(totalTimer)
            }
        }
        const onMessage = (raw: unknown): void => {
            if (!current) return
            const parsed = providerModelsClientMessageV1Schema.safeParse(raw)
            if (!parsed.success) {
                const frame = typeof raw === 'object' && raw !== null ? raw as { type?: unknown; requestId?: unknown } : undefined
                const id = providerModelsRequestIdSchema.safeParse(frame?.requestId)
                if (!started && frame?.type === 'provider-models.start' && id.success) {
                    started = true
                    requestId = id.data
                    fail(new TranslationError('CONFIG_INVALID', 'The model list connection is invalid.', { reason: 'models-request-invalid' }))
                } else close()
                return
            }
            const message = parsed.data
            if (message.type === 'provider-models.cancel') {
                if (requestId === message.requestId) close()
                return
            }
            if (started) { close(); return }
            started = true
            requestId = message.requestId
            if (inFlight >= MODELS_MAX_IN_FLIGHT) {
                fail(new TranslationError('PROVIDER_UNAVAILABLE', 'Model discovery is busy. Please try again.', { reason: 'models-busy' }))
                return
            }
            inFlight += 1
            controller = new AbortController()
            totalTimer = setTimeout(() => timeout('models-timeout-total'), deps.maxDurationMs ?? MODELS_MAX_DURATION_MS)
            void run(message.payload.connection, message.requestId, controller.signal)
        }
        port.onDisconnect.addListener(onDisconnect)
        port.onMessage.addListener(onMessage)
    }
}
