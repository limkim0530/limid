import * as z from 'zod/mini'

/**
 * Stable, UI-safe error codes. Provider raw errors are never transported.
 * STORAGE_FAILED covers local history storage failures; CONTENT_BLOCKED covers
 * provider safety refusals.
 */
export const PUBLIC_ERROR_CODES = [
    'AUTH_INVALID',
    'RATE_LIMITED',
    'PROVIDER_UNAVAILABLE',
    'NETWORK_FAILED',
    'REQUEST_TIMEOUT',
    'STREAM_INTERRUPTED',
    'CONFIG_INVALID',
    'CANCELLED',
    'STORAGE_FAILED',
    'CONTENT_BLOCKED',
    'UNKNOWN',
] as const

export type PublicErrorCode = (typeof PUBLIC_ERROR_CODES)[number]

export const publicErrorSchema = z.object({
    code: z.enum(PUBLIC_ERROR_CODES),
    message: z.string().check(z.maxLength(500)),
    retryable: z.boolean(),
    status: z.optional(z.int().check(z.minimum(100), z.maximum(599))),
    /** Stable sub-code the UI maps to a localized sentence; `message` is the English fallback. */
    reason: z.optional(z.string().check(z.regex(/^[a-z0-9-]{1,64}$/))),
    /** Seconds to wait, from a Retry-After header. */
    retryAfter: z.optional(z.int().check(z.minimum(0))),
})

export type PublicError = z.infer<typeof publicErrorSchema>
