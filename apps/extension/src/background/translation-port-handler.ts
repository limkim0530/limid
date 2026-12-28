import {
    DEFAULT_SETTINGS,
    translationClientMessageV1Schema,
    type HistorySurface,
    type HistoryWarning,
    type ProviderSettings,
    type PublicError,
    type TokenUsage,
    type TranslationStartMessageV1,
    type TranslationWorkerMessageV1,
} from '@limid/contracts'
import { isDictionaryLookup, translateSelection, isTranslationError, toPublicError, TranslationError, isCollectableTerm } from '@limid/core'
import { termSourceLanguage } from '@limid/core/language'
import { isVocabularyGenerationAction, parseVocabularyGenerationTerms } from '@limid/core/vocabulary-generation'
import { MAX_WORD_PREVIEW_LENGTH } from '@limid/core/word-lookup'
import { resolveCapabilities } from '@limid/model-capabilities'
import type { FetchLike } from '@limid/provider-clients/shared'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { HistoryRepository } from '../platform/chrome/storage/indexeddb-history-repository'
import type { VocabularyRepository } from '../platform/chrome/storage/indexeddb-vocabulary-repository'
import { DEFAULT_IDLE_TIMEOUT_MS, DEFAULT_MAX_DURATION_MS, KEEP_ALIVE_INTERVAL_MS, withActivity } from './activity-fetch'
import { createChatGateway } from './create-chat-gateway'
import { silentDiagnostics, type DiagnosticLogger } from './diagnostics'
import type { LoadModelCatalogs } from './model-catalogs'
import { resolveProvider } from './resolve-provider'
import { wordPreviewPool, type WordPreviewPool } from './word-preview-lifecycle'
import type { TranslationResultCache } from './translation-result-cache'
import { sha256Hex } from '../platform/chrome/storage/indexeddb-database'
import type { TranslationRuntime } from './translation-runtime-api'
import { vocabularySourceLanguage } from './vocabulary-language'

/** Structural subset of `chrome.runtime.Port`. */
export interface TranslationPortLike {
    name: string
    postMessage(message: TranslationWorkerMessageV1): void
    onMessage: { addListener(callback: (message: unknown) => void): void }
    onDisconnect: { addListener(callback: () => void): void }
}

export interface TranslationPortHandlerDeps {
    settings: SettingsRepository
    fetch: FetchLike
    /** No response headers or body bytes for this long aborts with REQUEST_TIMEOUT / timeout-idle. Default 60 s; the model's own setting wins. */
    idleTimeoutMs?: number
    /** Hard cap on one request; aborts with REQUEST_TIMEOUT / timeout-total. Default 10 min. */
    maxDurationMs?: number
    /** Counts as worker activity for Chrome; called regularly while a request runs. */
    keepAlive?: () => void
    log?: DiagnosticLogger
    now?: () => number
    /** Completed translations are stored here when `historySurface` is set and history is enabled. */
    history?: HistoryRepository
    /** Derived from the port sender by the caller; undefined means this port never records (e.g. connection tests). */
    historySurface?: HistorySurface | undefined
    /** Only the Options page may test a provider it has not saved; decided from the port sender. */
    allowConnectionTest?: boolean
    /** Runs after a successful history write, e.g. to signal open UIs. */
    onHistoryRecorded?: () => Promise<void>
    /** Vocabulary bookkeeping after a completed translation: auto-collect and review counts. */
    vocabulary?: VocabularyRepository
    /** Runs after the vocabulary changed because of a translation. */
    onVocabularyChanged?: () => Promise<void>
    /** The model catalogs, read once per request. A model neither of them knows gets no advanced parameters. */
    catalogs?: LoadModelCatalogs
    /** Content ports re-prove the native document and current sites at the actual fetch boundary. */
    validateSource?: (signal: AbortSignal) => Promise<void>
    previewPool?: WordPreviewPool
    previewIdleTimeoutMs?: number
    previewMaxDurationMs?: number
    translationCache?: TranslationResultCache
    runtime: TranslationRuntime
}

/**
 * Serve one `translation.v1` port. Every request owns an AbortController;
 * cancel is idempotent; disconnect aborts everything on the port.
 */
export function handleTranslationPort(port: TranslationPortLike, deps: TranslationPortHandlerDeps): void {
    const log = deps.log ?? silentDiagnostics
    const now = deps.now ?? Date.now
    const idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    const maxDurationMs = deps.maxDurationMs ?? DEFAULT_MAX_DURATION_MS
    const controllers = new Map<string, AbortController>()
    let disconnected = false
    let activePreview: AbortController | undefined

    const post = (message: TranslationWorkerMessageV1): void => {
        if (disconnected) {
            return
        }
        try {
            port.postMessage(message)
        } catch {
            // Port closed between the check and the send.
            disconnected = true
            for (const controller of controllers.values()) controller.abort()
        }
    }

    /** With `candidate`, a connection test: that provider replaces stored settings, which are neither read nor written. */
    const run = async (message: TranslationStartMessageV1, candidate?: ProviderSettings): Promise<void> => {
        const { requestId, payload } = message
        if (controllers.has(requestId)) {
            if (import.meta.env.DEV) log({ dev: true, event: 'translation.duplicate-request', requestId })
            return
        }
        const preview = payload.wordLookup === 'preview'
        if (preview) activePreview?.abort()
        const releasePreview = preview ? (deps.previewPool ?? wordPreviewPool).acquire() : undefined
        if (preview && !releasePreview) {
            post({ version: 1, type: 'translation.failed', requestId, payload: { error: { code: 'RATE_LIMITED', message: 'Word previews are busy. Try again.', retryable: true, reason: 'word-preview-busy' } } })
            return
        }
        const controller = new AbortController()
        controllers.set(requestId, controller)
        if (preview) activePreview = controller
        let terminal = false
        let stopSettings: (() => void) | undefined
        const ensureCurrent = (): void => { controller.signal.throwIfAborted(); if (terminal || disconnected || controllers.get(requestId) !== controller) throw new DOMException('Aborted', 'AbortError') }
        const startedAt = now()
        const abortWith = (reason: 'timeout-idle' | 'timeout-total', message: string) => () => {
            controller.abort(new TranslationError('REQUEST_TIMEOUT', message, { reason }))
        }
        const onIdle = abortWith('timeout-idle', 'The provider sent nothing in time.')
        let requestIdleMs = preview ? deps.previewIdleTimeoutMs ?? 15_000 : idleTimeoutMs
        let idleTimer = setTimeout(onIdle, requestIdleMs)
        const totalTimer = setTimeout(abortWith('timeout-total', 'The response took too long and was stopped.'), preview ? deps.previewMaxDurationMs ?? 20_000 : maxDurationMs)
        // Word previews end before Chrome's limit.
        const keepAliveTimer = preview || !deps.keepAlive ? undefined : setInterval(deps.keepAlive, KEEP_ALIVE_INTERVAL_MS)
        const finishPreview = (message?: TranslationWorkerMessageV1): void => {
            if (terminal) return
            terminal = true
            clearTimeout(idleTimer)
            clearTimeout(totalTimer)
            controller.signal.removeEventListener('abort', onPreviewAbort)
            try { stopSettings?.() } catch { /* Best effort; terminal always releases its slot. */ }
            stopSettings = undefined
            if (controllers.get(requestId) === controller) controllers.delete(requestId)
            if (activePreview === controller) activePreview = undefined
            releasePreview?.()
            if (message) post(message)
        }
        const onPreviewAbort = (): void => finishPreview(isTranslationError(controller.signal.reason)
            ? { version: 1, type: 'translation.failed', requestId, payload: { error: toPublicError(controller.signal.reason) } }
            : { version: 1, type: 'translation.cancelled', requestId })
        if (preview) controller.signal.addEventListener('abort', onPreviewAbort, { once: true })
        const send = (message: TranslationWorkerMessageV1): void => {
            if (!preview) { post(message); return }
            if (terminal || controller.signal.aborted) return
            if (message.type === 'translation.completed' || message.type === 'translation.failed' || message.type === 'translation.cancelled') finishPreview(message)
            else post(message)
        }
        /** Of the provider, once it is known. */
        let protocol: string | undefined
        const fail = (error: PublicError): void => {
            send({ version: 1, type: 'translation.failed', requestId, payload: { error } })
            log({ event: 'translation.failed', requestId, durationMs: now() - startedAt, error, protocol })
        }
        const complete = (payload: Extract<TranslationWorkerMessageV1, { type: 'translation.completed' }>['payload']): void =>
            send({ version: 1, type: 'translation.completed', requestId, payload })
        const checkPreviewSettings = (settings: Awaited<ReturnType<SettingsRepository['load']>>): void => {
            if (!preview) return
            if (!settings.rendering.wordHover) throw new TranslationError('CONFIG_INVALID', 'Enable word previews in settings.', { reason: 'word-preview-disabled' })
            if (settings.revision !== payload.settingsRevision) throw new TranslationError('CONFIG_INVALID', 'Settings changed. Try again.', { reason: 'word-preview-settings-changed' })
        }
        const validateSource = async (): Promise<void> => {
            await deps.validateSource?.(controller.signal)
            ensureCurrent()
        }
        const touch = (): void => {
            if (controller.signal.aborted || terminal) return
            clearTimeout(idleTimer)
            idleTimer = setTimeout(onIdle, requestIdleMs)
        }

        try {
            if (preview) {
                const stop = deps.settings.subscribe(next => { try { checkPreviewSettings(next) } catch (error) { controller.abort(error) } })
                if (terminal) stop()
                else stopSettings = stop
            }
            const settings = candidate ? { ...DEFAULT_SETTINGS, providers: [candidate], defaultProviderId: candidate.id } : await deps.settings.load()
            ensureCurrent()
            checkPreviewSettings(settings)
            const resolved = resolveProvider(settings, payload.providerId, payload.modelId)
            protocol = resolved.protocol
            if (!preview && resolved.model.idleTimeoutSeconds) {
                requestIdleMs = resolved.model.idleTimeoutSeconds * 1000
                touch()
            }
            const action = settings.actions.find((item) => item.id === (payload.actionId ?? 'translate'))
            if (!action) throw new TranslationError('CONFIG_INVALID', 'The selected action no longer exists. Choose another action.', { reason: 'action-gone' })
            if (isVocabularyGenerationAction(action.kind) && !parseVocabularyGenerationTerms(payload.text)) {
                throw new TranslationError('CONFIG_INVALID', 'Use one word or phrase per line, up to ten distinct terms.', { reason: 'generation-input-invalid' })
            }
            const outputRenderingFormat = preview ? 'text' : action.outputRenderingFormat
            const override = action.overrides.find((item) => item.providerId === resolved.provider.id && item.modelId === resolved.model.id)

            // Prove the page before local detection/cache compilation, then again at the actual fetch.
            await validateSource()
            const language = await deps.runtime.resolveLanguage(payload, action.kind === 'translate', controller.signal)
            ensureCurrent()
            // A word looked up in a result is explained in that result's language. Pair guesses stay out of the prompt.
            const sourceLanguage = language.sourceKind === 'context' ? language.sourceLanguage ?? payload.sourceLanguage : payload.sourceLanguage

            const catalogs = await deps.catalogs?.() ?? {}
            ensureCurrent()
            const capabilities = resolveCapabilities({
                protocol: resolved.provider.protocol,
                modelId: resolved.model.id,
                override: resolved.model.capabilities,
                catalogs,
            })
            if (import.meta.env.DEV) log({
                dev: true,
                event: 'translation.capabilities-resolved',
                requestId,
                protocol: resolved.provider.protocol,
                detail: capabilities.isUnknownModel ? 'unknown-model' : capabilities.source.kind,
            })

            let truncated = false
            const dictionaryMode = settings.vocabulary.dictionaryMode
            const dictionary = payload.wordLookup !== undefined || payload.contextualLookup !== undefined || isDictionaryLookup(payload.text, action, { dictionaryMode })
            const preferences = override?.generationPreferences ?? resolved.model.generationPreferences
            const cache = deps.historySurface && !preview ? deps.translationCache : undefined
            const key = cache && await sha256Hex(JSON.stringify([
                2, payload.text, sourceLanguage, language.targetLanguage, payload.contextualLookup, payload.wordLookup,
                resolved.provider.id, resolved.baseUrl, resolved.provider.apiKey, resolved.dialect, resolved.model.id,
                action.id, action.systemTemplate, action.userTemplate, outputRenderingFormat, dictionary, capabilities.capabilities, preferences,
            ]))
            const match = key && !payload.forceRefresh && await cache?.get(key)
            let resolution: Extract<TranslationWorkerMessageV1, { type: 'translation.resolved' }>['payload'] | undefined
            const gateway = createChatGateway({
                resolved,
                fetch: withActivity(async (input, init) => {
                    ensureCurrent()
                    try {
                        if (preview) { const latest = await deps.settings.load(); ensureCurrent(); checkPreviewSettings(latest) }
                        await validateSource()
                    } catch (error) { if (!controller.signal.aborted) controller.abort(error); throw error }
                    return deps.fetch(input, init)
                }, touch),
                capabilities: capabilities.capabilities,
                preferences: preview ? { ...preferences, maxOutputTokens: Math.min(preferences.maxOutputTokens ?? 1024, 1024) } : preferences,
                onCompiled: (compiled) => {
                    ensureCurrent()
                    resolution = {
                        language,
                        providerId: resolved.provider.id,
                        modelId: resolved.model.id,
                        actionId: action.id,
                        outputRenderingFormat,
                        effectivePreferences: compiled.effectivePreferences,
                        ...(dictionary ? { dictionary: true } : {}),
                        warnings: compiled.warnings,
                    }
                    send({ version: 1, type: 'translation.resolved', requestId, payload: resolution })
                    if (preview) send({ version: 1, type: 'translation.started', requestId })
                },
                onWarnings: (warnings) => {
                    if (import.meta.env.DEV) log({ dev: true, event: 'translation.compile-warnings', requestId, detail: warnings.map((w) => `${w.field}:${w.code}`).join(',') })
                },
                onTruncated: () => {
                    truncated = true
                    if (import.meta.env.DEV) log({ dev: true, event: 'translation.truncated', requestId, protocol: resolved.protocol })
                },
            })

            const events = translateSelection(
                { text: payload.text, sourceLanguage, targetLanguage: language.targetLanguage, ...(payload.contextualLookup ? { contextualLookup: { ...payload.contextualLookup } } : {}), ...(payload.wordLookup ? { wordLookup: payload.wordLookup } : {}) },
                { gateway, action, dictionaryMode, ...(preview ? { wordPreviewPrompt: deps.runtime.previewPrompt({ text: payload.text, sourceLanguage, targetLanguage: language.targetLanguage }) } : {}) },
                controller.signal
            )
            // History is written after the use case completes; a storage failure never changes the translation outcome.
            const recordHistory = async (result: string, usage?: TokenUsage): Promise<{ historyId?: string; historyWarning?: HistoryWarning }> => {
                if (!deps.history || !deps.historySurface || !settings.history.enabled || result.trim().length === 0) return {}
                try {
                    const item = await deps.history.record({
                        text: payload.text,
                        ...(payload.contextualLookup ? { contextualLookup: { ...payload.contextualLookup } } : {}),
                        ...(payload.wordLookup === 'details' ? { wordLookup: 'details' } : {}),
                        result,
                        outputRenderingFormat,
                        resultTruncated: truncated,
                        sourceLanguage,
                        targetLanguage: language.targetLanguage,
                        actionId: action.id,
                        actionName: action.name,
                        providerId: resolved.provider.id,
                        providerName: resolved.provider.name,
                        modelId: resolved.model.id,
                        surface: deps.historySurface,
                        ...(usage ? { usage } : {}),
                    }, { maxItems: settings.history.maxItems })
                    try { await deps.onHistoryRecorded?.() } catch { if (import.meta.env.DEV) log({ dev: true, event: 'history.notify-failed', requestId }) }
                    if (import.meta.env.DEV) log({ dev: true, event: 'history.recorded', requestId })
                    return { historyId: item.id }
                } catch (error) {
                    const publicError = toPublicError(error)
                    log({ event: 'history.write-failed', requestId, error: publicError })
                    return { historyWarning: publicError.reason === 'history-capacity' ? 'history-capacity' : 'history-failed' }
                }
            }
            /**
             * Vocabulary bookkeeping: only real translation surfaces (those with a history surface) and only the
             * translate action. A term that is already saved gets its review count bumped; otherwise a single word in
             * dictionary mode is saved when auto-collect is on. Failures only log.
             */
            const updateVocabulary = async (result: string): Promise<void> => {
                const term = payload.contextualLookup ? payload.text.slice(payload.contextualLookup.start, payload.contextualLookup.end) : payload.text
                if (!deps.vocabulary || !deps.historySurface || action.kind !== 'translate' || !isCollectableTerm(term) || result.trim().length === 0) return
                try {
                    const textLanguage = language.sourceLanguage ?? 'auto'
                    const wordLanguage = vocabularySourceLanguage(term, payload.contextualLookup ? termSourceLanguage(term, textLanguage) : textLanguage, settings.translation.autoTargets)
                    const reviewed = await deps.vocabulary.touch(term, wordLanguage)
                    if (!reviewed && !(dictionary && settings.vocabulary.autoCollect)) return
                    if (!reviewed) await deps.vocabulary.collect({ term, description: result, sourceLanguage: wordLanguage, targetLanguage: language.targetLanguage })
                    await deps.onVocabularyChanged?.().catch(() => { if (import.meta.env.DEV) log({ dev: true, event: 'vocabulary.notify-failed', requestId }) })
                    if (import.meta.env.DEV) log({ dev: true, event: reviewed ? 'vocabulary.reviewed' : 'vocabulary.auto-collected', requestId })
                } catch (error) {
                    log({ event: 'vocabulary.write-failed', requestId, error: toPublicError(error) })
                }
            }
            if (match) {
                await validateSource()
                await updateVocabulary(match.text)
                ensureCurrent()
                send({ version: 1, type: 'translation.resolved', requestId, payload: { ...match.resolution, language } })
                complete({ text: match.text })
                return
            }
            let previewLength = 0
            for await (const event of events) {
                if (preview && terminal) break
                switch (event.type) {
                    case 'started':
                        if (!preview) send({ version: 1, type: 'translation.started', requestId })
                        break
                    case 'delta':
                        if (preview) {
                            previewLength += event.text.length
                            if (previewLength > MAX_WORD_PREVIEW_LENGTH) controller.abort(new TranslationError('STREAM_INTERRUPTED', 'The word preview exceeded its limit.', { reason: 'word-preview-output-limit' }))
                        } else send({ version: 1, type: 'translation.delta', requestId, payload: { text: event.text } })
                        break
                    case 'completed': {
                        if (preview) {
                            ensureCurrent()
                            const value = truncated ? undefined : deps.runtime.normalizePreview(event.text)
                            if (!value) throw new TranslationError('STREAM_INTERRUPTED', 'The word preview could not be read.', { reason: 'word-preview-output-invalid' })
                            complete({ text: value })
                            break
                        }
                        const historyOutcome = await recordHistory(event.text, event.usage)
                        await updateVocabulary(event.text)
                        if (key && resolution && !truncated && !controller.signal.aborted) await cache?.save(key, { text: event.text, resolution })
                        complete({ text: event.text, ...(event.usage ? { usage: event.usage } : {}), ...historyOutcome, ...(truncated ? { truncated: true } : {}) })
                        if (import.meta.env.DEV) log({ dev: true, event: 'translation.completed', requestId, durationMs: now() - startedAt })
                        break
                    }
                    case 'failed':
                        fail(event.error)
                        break
                    case 'cancelled':
                        send({ version: 1, type: 'translation.cancelled', requestId })
                        if (import.meta.env.DEV) log({ dev: true, event: 'translation.cancelled', requestId, durationMs: now() - startedAt })
                        break
                }
            }
        } catch (error) {
            // Errors before the use case started (settings, source checks).
            if (controller.signal.aborted && !isTranslationError(controller.signal.reason)) {
                send({ version: 1, type: 'translation.cancelled', requestId })
                return
            }
            fail(toPublicError(controller.signal.aborted ? controller.signal.reason : error))
        } finally {
            clearTimeout(idleTimer)
            clearTimeout(totalTimer)
            clearInterval(keepAliveTimer)
            if (preview) finishPreview()
            if (controllers.get(requestId) === controller) controllers.delete(requestId)
        }
    }

    port.onMessage.addListener((raw) => {
        const parsed = translationClientMessageV1Schema.safeParse(raw)
        if (!parsed.success) {
            log({ event: 'translation.invalid-message', detail: parsed.error.issues[0]?.path.join('.') ?? '' })
            const requestId = readRequestId(raw)
            if (requestId) {
                post({
                    version: 1,
                    type: 'translation.failed',
                    requestId,
                    payload: {
                        error: { code: 'CONFIG_INVALID', message: 'The translation request was rejected as invalid.', retryable: false, reason: 'request-invalid' },
                    },
                })
            }
            return
        }
        const message = parsed.data
        if (message.type === 'translation.cancel') {
            controllers.get(message.requestId)?.abort()
            return
        }
        const reject = (): void => post({ version: 1, type: 'translation.failed', requestId: message.requestId, payload: {
            error: { code: 'CONFIG_INVALID', message: 'The translation request was rejected as invalid.', retryable: false, reason: 'request-invalid' },
        } })
        if (message.type === 'translation.test') {
            if (!deps.allowConnectionTest) { reject(); return }
            void run({ version: 1, type: 'translation.start', requestId: message.requestId, payload: { text: 'Hello', sourceLanguage: 'en', targetLanguage: 'en', actionId: 'translate' } }, message.payload.provider)
            return
        }
        if ((message.payload.contextualLookup !== undefined || message.payload.wordLookup !== undefined) && deps.historySurface !== 'workbench' && deps.historySurface !== 'quick') {
            reject()
            return
        }
        void run(message)
    })

    port.onDisconnect.addListener(() => {
        disconnected = true
        for (const controller of controllers.values()) {
            controller.abort()
        }
        controllers.clear()
        if (import.meta.env.DEV) log({ dev: true, event: 'translation.port-disconnected' })
    })
}

function readRequestId(raw: unknown): string | undefined {
    if (typeof raw === 'object' && raw !== null && typeof (raw as { requestId?: unknown }).requestId === 'string') {
        const id = (raw as { requestId: string }).requestId
        return id.length > 0 && id.length <= 64 ? id : undefined
    }
    return undefined
}
