import type { PublicError, PublicErrorCode } from '@limid/contracts'

export interface TranslationErrorOptions {
    retryable?: boolean
    status?: number
    /** Stable sub-code for the UI's localized text; kebab-case. */
    reason?: string
    /** Seconds to wait before retrying, from a Retry-After header. */
    retryAfter?: number
    cause?: unknown
}

/**
 * The only error type that crosses the Core boundary. Provider or platform
 * code constructs it with a stable code and a UI-safe message; `cause` keeps
 * the raw error for diagnostics but is never serialised into a PublicError.
 */
export class TranslationError extends Error {
    readonly code: PublicErrorCode
    readonly retryable: boolean
    readonly status: number | undefined
    readonly reason: string | undefined
    readonly retryAfter: number | undefined

    constructor(code: PublicErrorCode, message: string, options: TranslationErrorOptions = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause })
        this.name = 'TranslationError'
        this.code = code
        this.retryable = options.retryable ?? DEFAULT_RETRYABLE[code]
        this.status = options.status
        this.reason = options.reason
        this.retryAfter = options.retryAfter
    }

    toPublicError(): PublicError {
        return {
            code: this.code,
            message: this.message,
            retryable: this.retryable,
            ...(this.status === undefined ? {} : { status: this.status }),
            ...(this.reason === undefined ? {} : { reason: this.reason }),
            ...(this.retryAfter === undefined ? {} : { retryAfter: this.retryAfter }),
        }
    }
}

const DEFAULT_RETRYABLE: Record<PublicErrorCode, boolean> = {
    AUTH_INVALID: false,
    RATE_LIMITED: true,
    PROVIDER_UNAVAILABLE: true,
    NETWORK_FAILED: true,
    REQUEST_TIMEOUT: true,
    STREAM_INTERRUPTED: true,
    CONFIG_INVALID: false,
    CANCELLED: false,
    STORAGE_FAILED: true,
    CONTENT_BLOCKED: false,
    UNKNOWN: false,
}

export function isTranslationError(value: unknown): value is TranslationError {
    return value instanceof TranslationError || (typeof value === 'object' && value !== null && (value as { name?: unknown }).name === 'TranslationError' && 'code' in value)
}

export function isAbortError(value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as { name?: unknown }).name === 'AbortError'
}

/**
 * Normalise anything thrown along the pipeline into a UI-safe PublicError.
 * Raw messages from unknown errors are deliberately not forwarded.
 */
export function toPublicError(value: unknown): PublicError {
    if (isTranslationError(value)) {
        return value instanceof TranslationError
            ? value.toPublicError()
            : {
                  code: (value as TranslationError).code,
                  message: (value as TranslationError).message,
                  retryable: (value as TranslationError).retryable,
                  ...((value as TranslationError).reason === undefined ? {} : { reason: (value as TranslationError).reason }),
              }
    }
    if (isAbortError(value)) {
        return { code: 'CANCELLED', message: 'The request was cancelled.', retryable: false }
    }
    return { code: 'UNKNOWN', message: 'Something went wrong while translating.', retryable: false }
}
