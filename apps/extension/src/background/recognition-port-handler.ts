import type { RecognitionStart, RecognitionWorkerMessage } from '@limid/contracts/recognition'
import type { PublicError } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { buildRecognitionPrompt, parseRecognizedText } from '@limid/core/recognition'
import type { resolveCapabilities } from '@limid/model-capabilities'
import type { FetchLike } from '@limid/provider-clients/shared'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { DEFAULT_IDLE_TIMEOUT_MS, DEFAULT_MAX_DURATION_MS, KEEP_ALIVE_INTERVAL_MS, withActivity } from './activity-fetch'
import type { createChatGateway } from './create-chat-gateway'
import type { DiagnosticLogger } from './diagnostics'
import type { LoadModelCatalogs } from './model-catalogs'
import type { resolveProvider } from './resolve-provider'

/** Structural subset of `chrome.runtime.Port`. */
export interface RecognitionPortLike {
    postMessage(message: RecognitionWorkerMessage): void
    disconnect(): void
    onMessage: { addListener(callback: (message: unknown) => void): void }
    onDisconnect: { addListener(callback: () => void): void }
}

/**
 * The Worker's startup file owns the schema and the provider clients. It hands them over, so this on-demand script
 * brings no second copy of either.
 */
export interface RecognitionPortDeps {
    parse: (raw: unknown) => RecognitionStart['payload'] | undefined
    settings: Pick<SettingsRepository, 'load'>
    catalogs: LoadModelCatalogs
    fetch: FetchLike
    keepAlive: () => void
    resolveProvider: typeof resolveProvider
    resolveCapabilities: typeof resolveCapabilities
    createChatGateway: typeof createChatGateway
    toPublicError: (error: unknown) => PublicError
    log?: DiagnosticLogger
    idleTimeoutMs?: number
    maxDurationMs?: number
}

const invalid = (reason: string, message: string): TranslationError => new TranslationError('CONFIG_INVALID', message, { reason })

/** What the same refusals mean when a picture was sent. */
const PICTURE_REASONS: Record<string, string> = {
    'request-rejected': 'image-rejected', 'request-too-large': 'image-too-large',
    'provider-gone': 'recognition-model-gone', 'model-gone': 'recognition-model-gone',
}

/**
 * Serves one `recognition.v1` port: one picture, one answer. Disconnecting is the only way
 * to cancel. The picture is neither stored nor logged.
 */
export function handleRecognitionPort(port: RecognitionPortLike, deps: RecognitionPortDeps): void {
    const controller = new AbortController()
    const { signal } = controller
    let started = false
    let finished = false
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let totalTimer: ReturnType<typeof setTimeout> | undefined
    let keepAliveTimer: ReturnType<typeof setInterval> | undefined

    const finish = (message?: RecognitionWorkerMessage): void => {
        if (finished) return
        finished = true
        clearTimeout(idleTimer)
        clearTimeout(totalTimer)
        clearInterval(keepAliveTimer)
        if (message) try { port.postMessage(message) } catch { /* The page is gone. */ }
        // Also ends a request that is still running after a timeout.
        controller.abort()
    }
    const fail = (error: unknown): void => {
        if (finished) return
        const publicError = deps.toPublicError(error)
        const reason = PICTURE_REASONS[publicError.reason ?? ''] ?? publicError.reason
        // Settings do not help with a picture that is too large.
        finish({ version: 1, type: 'recognition.failed', payload: { error: { ...publicError, ...(reason ? { reason } : {}), ...(reason === 'image-too-large' ? { code: 'UNKNOWN' as const } : {}) } } })
        deps.log?.({ event: 'recognition.failed', error: publicError })
    }

    const run = async ({ providerId, modelId, image }: RecognitionStart['payload']): Promise<void> => {
        let idleMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
        const touch = (): void => {
            if (finished) return
            clearTimeout(idleTimer)
            idleTimer = setTimeout(() => fail(new TranslationError('REQUEST_TIMEOUT', 'The provider sent nothing in time.', { reason: 'timeout-idle' })), idleMs)
        }
        touch()
        totalTimer = setTimeout(() => fail(new TranslationError('REQUEST_TIMEOUT', 'The response took too long and was stopped.', { reason: 'timeout-total' })), deps.maxDurationMs ?? DEFAULT_MAX_DURATION_MS)
        keepAliveTimer = setInterval(deps.keepAlive, KEEP_ALIVE_INTERVAL_MS)
        try {
            const settings = await deps.settings.load()
            // The picture only goes to the receiver the page has shown.
            const chosen = settings.ocr.model
            if (chosen?.providerId !== providerId || chosen.modelId !== modelId) {
                throw invalid('recognition-model-changed', 'The recognition model was changed in settings.')
            }
            const resolved = deps.resolveProvider(settings, providerId, modelId)
            if (resolved.model.idleTimeoutSeconds) {
                idleMs = resolved.model.idleTimeoutSeconds * 1000
                touch()
            }
            const catalogs = await deps.catalogs()
            const { capabilities } = deps.resolveCapabilities({ protocol: resolved.protocol, modelId, override: resolved.model.capabilities, catalogs })
            if (finished) return
            const gateway = deps.createChatGateway({
                resolved, capabilities, preferences: resolved.model.generationPreferences, fetch: withActivity(deps.fetch, touch),
            })
            let answer = ''
            for await (const event of gateway.stream({ messages: buildRecognitionPrompt(image) }, signal)) {
                if (event.type === 'delta') answer += event.text
                else {
                    finish({ version: 1, type: 'recognition.completed', payload: { text: parseRecognizedText(answer), ...(event.truncated ? { truncated: true } : {}) } })
                    return
                }
            }
            throw new TranslationError('STREAM_INTERRUPTED', 'The provider closed the stream before finishing.', { reason: 'stream-closed' })
        } catch (error) {
            fail(error)
        }
    }

    port.onMessage.addListener((raw) => {
        if (started) return
        started = true
        const payload = deps.parse(raw)
        if (payload) void run(payload)
        else fail(invalid('request-invalid', 'The recognition request was rejected as invalid.'))
    })
    port.onDisconnect.addListener(() => finish())
}
