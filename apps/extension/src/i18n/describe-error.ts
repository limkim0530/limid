import type { PublicError } from '@limid/contracts'
import type { CommonMessages } from './messages/common'
import type { Translator } from './translator'

/**
 * Error text for the UI. Title by code; body by sub-code when the catalog knows
 * it, else the code's generic sentence (with `origin`, `status` or `retryAfter`
 * where they exist), else the English `message` the worker or package produced.
 */
export interface DescribedError {
    title: string
    text: string
    error: PublicError
}

/** Anything a client may throw that carries a PublicError. */
export interface PublicErrorCarrier {
    error: PublicError
}

export function isPublicErrorCarrier(value: unknown): value is PublicErrorCarrier {
    if (typeof value !== 'object' || value === null || !('error' in value)) return false
    const error = (value as { error?: unknown }).error
    return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' && typeof (error as { message?: unknown }).message === 'string'
}

export function errorText(error: PublicError, t: Translator<CommonMessages>): string {
    if (error.reason) {
        const key = `error.reason.${error.reason}`
        if (t.has(key)) return t.t(key)
    }
    switch (error.code) {
        case 'RATE_LIMITED':
            return error.retryAfter === undefined ? t.t('error.RATE_LIMITED.message') : t.t('error.RATE_LIMITED.retryAfter', { retryAfter: error.retryAfter })
        case 'PROVIDER_UNAVAILABLE':
            return error.status === undefined ? t.t('error.PROVIDER_UNAVAILABLE.message') : t.t('error.PROVIDER_UNAVAILABLE.status', { status: error.status })
        case 'UNKNOWN':
            return error.status === undefined ? error.message : t.t('error.UNKNOWN.status', { status: error.status })
        case 'CONFIG_INVALID':
        case 'STORAGE_FAILED':
            // Variable detail lives in the message; without a known sub-code keep it rather than a vague sentence.
            return error.message
        default:
            return t.t(`error.${error.code}.message`)
    }
}

export function describeError(error: PublicError, t: Translator<CommonMessages>): DescribedError {
    return { title: t.t(`error.${error.code}.title`), text: errorText(error, t), error }
}

/**
 * Text for a caught `unknown` (client calls): a carried PublicError is
 * localized, anything else gets the caller's fallback sentence. Raw `Error`
 * messages are not shown: they are English internals.
 */
export function failureText(reason: unknown, t: Translator<CommonMessages>, fallback: string): string {
    return isPublicErrorCarrier(reason) ? errorText(reason.error, t) : fallback
}

export interface WarningLike {
    reason?: string | undefined
    message: string
    min?: number | undefined
    max?: number | undefined
    value?: string | undefined
}

/** Capability warning text by sub-code, else the English message. */
export function warningText(warning: WarningLike, t: Translator<CommonMessages>): string {
    const key = warning.reason ? `warning.${warning.reason}` : ''
    if (!key || !t.has(key)) return warning.message
    return t.t(key, {
        ...(warning.min === undefined ? {} : { min: warning.min }),
        ...(warning.max === undefined ? {} : { max: warning.max }),
        ...(warning.value === undefined ? {} : { value: warning.value }),
    })
}
