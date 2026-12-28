import type { PublicError, PublicErrorCode, QuickCardLayout, QuickCardPlacement, QuickCardPosition, RuntimeResponseV1, SettingsPortMessageV1, SettingsProjectionV1, SpeechSettings } from '@limid/contracts'
import { isTheme } from '../../../features/appearance/apply-theme'
import { parseAppearancePreferences } from '../../../features/appearance/appearance-values'
import { isLocale } from '../../../i18n/locale'

/** Local mirrors: runtime Schema imports would pull Contracts / zod into the Kernel. Tests compare the real schemas. */
export const CARD_LAYOUTS: readonly QuickCardLayout[] = ['standard', 'compact']
export const CARD_PLACEMENTS: readonly QuickCardPlacement[] = ['selection', 'remembered']
export const PAGE_CARD_MAX_OFFSET = 10000
export const PAGE_SPEECH_MIN_RATE = 0.5
export const PAGE_SPEECH_MAX_RATE = 2
export const PAGE_LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
export const PAGE_PUBLIC_ERROR_CODES: readonly PublicErrorCode[] = [
    'AUTH_INVALID', 'RATE_LIMITED', 'PROVIDER_UNAVAILABLE',
    'NETWORK_FAILED', 'REQUEST_TIMEOUT', 'STREAM_INTERRUPTED', 'CONFIG_INVALID',
    'CANCELLED', 'STORAGE_FAILED', 'CONTENT_BLOCKED', 'UNKNOWN',
]

type SitePolicyPayload = Extract<RuntimeResponseV1, { type: 'site-policy' }>['payload']

export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isString(value: unknown, min: number, max: number): value is string {
    if (typeof value !== 'string') return false
    let length = 0
    for (const _point of value) {
        length += 1
        if (length > max) return false
    }
    return length >= min
}

function isInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function isEnum<T extends string>(value: unknown, values: readonly T[]): value is T {
    return values.some((item) => item === value)
}

function isLanguage(value: unknown): value is string {
    return isString(value, 2, 35) && value.toLowerCase() !== 'und' && PAGE_LANGUAGE_CODE_PATTERN.test(value)
}

function parseAxis<E extends string>(raw: unknown, edges: readonly E[]): { edge: E; offset: number } | undefined {
    if (!isObject(raw) || !isEnum(raw.edge, edges) || !isInteger(raw.offset, 0, PAGE_CARD_MAX_OFFSET)) return undefined
    return { edge: raw.edge, offset: raw.offset }
}

function parsePosition(raw: unknown): QuickCardPosition | undefined {
    if (!isObject(raw)) return undefined
    const x = parseAxis(raw.x, ['left', 'right'] as const)
    const y = parseAxis(raw.y, ['top', 'bottom'] as const)
    return x && y ? { x, y } : undefined
}

function parsePolicy(raw: unknown): SitePolicyPayload | undefined {
    if (!isObject(raw) || typeof raw.enabled !== 'boolean' || !isTheme(raw.theme) || !isLocale(raw.locale)
        || typeof raw.inputControls !== 'boolean' || typeof raw.autoOpen !== 'boolean' || typeof raw.highlight !== 'boolean') return undefined
    const appearance = parseAppearancePreferences(raw.appearance)
    if (appearance === undefined) return undefined
    const card = raw.card
    if (!isObject(card) || !isEnum(card.layout, CARD_LAYOUTS) || typeof card.startPinned !== 'boolean'
        || !isEnum(card.placement, CARD_PLACEMENTS)) return undefined
    const position = card.position === undefined ? undefined : parsePosition(card.position)
    if (card.position !== undefined && position === undefined) return undefined
    return {
        enabled: raw.enabled, theme: raw.theme, locale: raw.locale,
        inputControls: raw.inputControls, autoOpen: raw.autoOpen, highlight: raw.highlight,
        appearance,
        card: { layout: card.layout, startPinned: card.startPinned, placement: card.placement, ...(position === undefined ? {} : { position }) },
    }
}

function parseSpeech(raw: unknown): SpeechSettings | undefined {
    if (!isObject(raw) || typeof raw.rate !== 'number' || !Number.isFinite(raw.rate)
        || raw.rate < PAGE_SPEECH_MIN_RATE || raw.rate > PAGE_SPEECH_MAX_RATE
        || !Array.isArray(raw.voices) || raw.voices.length > 100) return undefined
    const rawVoices: unknown[] = raw.voices
    const voices: SpeechSettings['voices'] = []
    const languages = new Set<string>()
    for (const voice of rawVoices) {
        if (!isObject(voice) || !isLanguage(voice.language) || !isString(voice.voiceURI, 1, 500) || languages.has(voice.language)) return undefined
        languages.add(voice.language)
        voices.push({ language: voice.language, voiceURI: voice.voiceURI })
    }
    return { rate: raw.rate, voices }
}

/** Complete current projection, copied at every level. Missing optional fields are omitted; invalid present ones fail. */
export function parseSettingsProjection(raw: unknown): SettingsProjectionV1 | undefined {
    if (!isObject(raw) || raw.version !== 1 || !isInteger(raw.revision, 0) || typeof raw.hasDefaultProvider !== 'boolean') return undefined
    const { defaultProviderName, defaultProviderId, defaultModelId, translation, rendering } = raw
    if ((defaultProviderName !== undefined && !isString(defaultProviderName, 0, 100))
        || (defaultProviderId !== undefined && !isString(defaultProviderId, 0, 64))
        || (defaultModelId !== undefined && !isString(defaultModelId, 0, 200))) return undefined
    if (!isObject(translation) || (translation.sourceLanguage !== 'auto' && !isLanguage(translation.sourceLanguage))
        || (translation.targetLanguage !== 'auto' && !isLanguage(translation.targetLanguage)) || !isObject(rendering) || typeof rendering.markdown !== 'boolean' || typeof rendering.wordHover !== 'boolean'
        || typeof rendering.lookupAutomatically !== 'boolean' || typeof rendering.readLookupAloud !== 'boolean') return undefined
    const pair = translation.autoTargets
    if (!isObject(pair) || !isLanguage(pair.first) || !isLanguage(pair.second)
        || pair.first.toLowerCase().split('-')[0] === pair.second.toLowerCase().split('-')[0]) return undefined
    if (!Array.isArray(raw.actions) || raw.actions.length > 100) return undefined
    const actions: SettingsProjectionV1['actions'] = []
    for (const action of raw.actions as unknown[]) {
        if (!isObject(action) || !isString(action.id, 1, 64) || !isString(action.name, 1, 100)) return undefined
        actions.push({ id: action.id, name: action.name })
    }
    const speech = parseSpeech(raw.speech)
    if (speech === undefined) return undefined
    let pageAction: SettingsProjectionV1['pageAction']
    if (raw.pageAction !== undefined) {
        if (!isObject(raw.pageAction) || !isString(raw.pageAction.id, 1, 64) || !isString(raw.pageAction.name, 1, 100)) return undefined
        pageAction = { id: raw.pageAction.id, name: raw.pageAction.name }
    }
    if (raw.pageModel !== undefined && raw.pageModel !== 'set' && raw.pageModel !== 'missing') return undefined
    return {
        version: 1, revision: raw.revision, hasDefaultProvider: raw.hasDefaultProvider,
        ...(defaultProviderName === undefined ? {} : { defaultProviderName }),
        ...(defaultProviderId === undefined ? {} : { defaultProviderId }),
        ...(defaultModelId === undefined ? {} : { defaultModelId }),
        translation: { sourceLanguage: translation.sourceLanguage, targetLanguage: translation.targetLanguage, autoTargets: { first: pair.first, second: pair.second } },
        speech, rendering: { markdown: rendering.markdown, wordHover: rendering.wordHover, lookupAutomatically: rendering.lookupAutomatically, readLookupAloud: rendering.readLookupAloud },
        actions,
        ...(pageAction === undefined ? {} : { pageAction }),
        ...(raw.pageModel === undefined ? {} : { pageModel: raw.pageModel }),
    }
}

export function parsePublicError(raw: unknown): PublicError | undefined {
    if (!isObject(raw) || !isEnum(raw.code, PAGE_PUBLIC_ERROR_CODES) || !isString(raw.message, 0, 500)
        || typeof raw.retryable !== 'boolean') return undefined
    const { status, reason, retryAfter } = raw
    if ((status !== undefined && !isInteger(status, 100, 599))
        || (reason !== undefined && (typeof reason !== 'string' || !/^[a-z0-9-]{1,64}$/.test(reason)))
        || (retryAfter !== undefined && !isInteger(retryAfter, 0))) return undefined
    return {
        code: raw.code, message: raw.message, retryable: raw.retryable,
        ...(status === undefined ? {} : { status }),
        ...(reason === undefined ? {} : { reason }),
        ...(retryAfter === undefined ? {} : { retryAfter }),
    }
}

/** One-shot responses share a closed, complete parser; callers still check their expected success type. */
export function parseRuntimeResponse(raw: unknown): RuntimeResponseV1 | undefined {
    if (!isObject(raw) || raw.version !== 1) return undefined
    switch (raw.type) {
        case 'ok': return { version: 1, type: 'ok' }
        case 'site-policy': {
            const payload = parsePolicy(raw.payload)
            return payload === undefined ? undefined : { version: 1, type: 'site-policy', payload }
        }
        case 'settings.projection': {
            const payload = parseSettingsProjection(raw.payload)
            return payload === undefined ? undefined : { version: 1, type: 'settings.projection', payload }
        }
        case 'error': {
            if (!isObject(raw.payload)) return undefined
            const error = parsePublicError(raw.payload.error)
            return error === undefined ? undefined : { version: 1, type: 'error', payload: { error } }
        }
        default: return undefined
    }
}

/** Only these two signals belong to settings.v1; no raw payload or extra envelope properties escape. */
export function parseSettingsPortMessage(raw: unknown): SettingsPortMessageV1 | undefined {
    if (!isObject(raw) || raw.version !== 1) return undefined
    if (raw.type === 'vocabulary.changed') return { version: 1, type: 'vocabulary.changed' }
    if (raw.type !== 'settings.projection') return undefined
    const payload = parseSettingsProjection(raw.payload)
    return payload === undefined ? undefined : { version: 1, type: 'settings.projection', payload }
}
