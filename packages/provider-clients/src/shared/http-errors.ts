import { TranslationError } from '@limid/core'

/** Short, non-sensitive identifiers extracted from a provider error body. */
export interface ProviderErrorHint {
    code?: string
    type?: string
    /**
     * Body shape when it is recognisably another API's: Google's protobuf error, an HTML page, or OpenAI refusing a Responses-only model on Chat Completions.
     */
    shape?: 'google' | 'html' | 'responses-only'
}

interface OpenAIStyleErrorBody {
    error?: { message?: unknown; type?: unknown; code?: unknown; status?: unknown } | string
    message?: unknown
}

/** Google's JSON-to-protobuf field error; the fixed prefix identifies the API family without reading the rest. */
const GOOGLE_UNKNOWN_FIELD_PREFIX = 'Invalid JSON payload received. Unknown name'

/** OpenAI's 404 for `-pro` / codex models requested on `/v1/chat/completions`; only the prefix is matched, the message never forwarded. */
const RESPONSES_ONLY_MODEL_PREFIX = 'This model is only supported in v1/responses'

/**
 * True when a response is a web page rather than an API reply: an HTML content
 * type, or a body that starts with a document tag. Checked on every status; the
 * body is only inspected by prefix.
 */
export function looksLikeHtml(headers: Headers | undefined, bodyPrefix: string): boolean {
    const contentType = headers?.get('content-type')?.toLowerCase() ?? ''
    if (contentType.includes('text/html')) return true
    const head = bodyPrefix.trimStart().slice(0, 15).toLowerCase()
    return head.startsWith('<!doctype') || head.startsWith('<html')
}

/** Anthropic and OpenAI share this error type; Google's `error.status` never takes it. */
export const INVALID_REQUEST_ERROR_TYPE = 'invalid_request_error'

/** UI-safe message shared by every protocol for safety refusals. */
export const CONTENT_BLOCKED_MESSAGE = 'The provider declined to process this content. Try another model or provider, or adjust the text.'

/**
 * Extract a provider error type/code without forwarding free-form text.
 * Understands the OpenAI shape (`error.type` / `error.code`); Anthropic bodies
 * share `error.type`. Gemini has its own reader in its client.
 */
export function readProviderErrorHint(bodyText: string, headers?: Headers): ProviderErrorHint {
    if (looksLikeHtml(headers, bodyText)) return { shape: 'html' }
    try {
        const parsed = JSON.parse(bodyText) as OpenAIStyleErrorBody
        const error = typeof parsed.error === 'object' && parsed.error !== null ? parsed.error : undefined
        const message = typeof error?.message === 'string' ? error.message : ''
        const google = typeof error?.status === 'string' && message.startsWith(GOOGLE_UNKNOWN_FIELD_PREFIX)
        const responsesOnly = message.startsWith(RESPONSES_ONLY_MODEL_PREFIX)
        return {
            ...(typeof error?.code === 'string' ? { code: error.code } : {}),
            ...(typeof error?.type === 'string' ? { type: error.type } : {}),
            ...(google ? { shape: 'google' as const } : responsesOnly ? { shape: 'responses-only' as const } : {}),
        }
    } catch {
        return {}
    }
}

/** The endpoint answered in another API's format: the base URL does not match the selected protocol. */
export function endpointMismatchError(status: number | undefined, shape: 'google' | 'html' | 'other-protocol'): TranslationError {
    if (shape === 'html') {
        return new TranslationError('CONFIG_INVALID', 'The base URL returned a web page instead of an API response. Check the base URL.', {
            ...(status === undefined ? {} : { status }),
            reason: 'endpoint-not-api',
        })
    }
    return new TranslationError('CONFIG_INVALID', 'The endpoint replied in another API\'s format. Check that the base URL matches the selected protocol.', {
        ...(status === undefined ? {} : { status }),
        reason: 'endpoint-protocol-mismatch',
    })
}

/**
 * Map a non-2xx HTTP response to a stable error. Raw provider messages are
 * not forwarded to the UI; only the status and a short hint code are kept.
 * Protocol clients pass their own `hint` when the body shape differs.
 */
export function mapHttpError(status: number, bodyText: string, headers: Headers, hint: ProviderErrorHint = readProviderErrorHint(bodyText, headers)): TranslationError {
    // A web page is never a provider reply, whatever the status.
    if (hint.shape === 'html' || looksLikeHtml(headers, bodyText)) {
        return endpointMismatchError(status, 'html')
    }
    if (status === 401 || status === 403) {
        return new TranslationError('AUTH_INVALID', 'The provider rejected the API key.', { status })
    }
    if (status === 429) {
        const retryAfter = parseRetryAfter(headers.get('retry-after'))
        const suffix = retryAfter === undefined ? '' : ` Retry after ${retryAfter}s.`
        return new TranslationError('RATE_LIMITED', `The provider is rate limiting requests.${suffix}`, { status, retryable: true, ...(retryAfter === undefined ? {} : { retryAfter }) })
    }
    // OpenAI answers 404 (observed) for a `-pro` / codex model on Chat Completions; a 400 with the same message is treated alike.
    if (hint.shape === 'responses-only' && (status === 404 || status === 400)) {
        return new TranslationError('CONFIG_INVALID', 'This model is only served by the OpenAI Responses API. Switch this provider\'s protocol to OpenAI Responses.', {
            status,
            reason: 'model-requires-responses',
        })
    }
    if (status === 404) {
        return new TranslationError('CONFIG_INVALID', 'The provider endpoint or model was not found. Check the base URL and model name.', {
            status,
            reason: 'endpoint-not-found',
        })
    }
    if (status === 400 || status === 422) {
        if (hint.shape === 'google') {
            return endpointMismatchError(status, 'google')
        }
        const detail = hint.code ?? hint.type
        if (detail === 'content_filter') {
            return new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE, { status })
        }
        return new TranslationError(
            'CONFIG_INVALID',
            detail
                ? `The provider rejected the request (${detail}). Check the model and generation settings.`
                : 'The provider rejected the request. Check the model and generation settings.',
            { status, reason: 'request-rejected' }
        )
    }
    if (status === 413) {
        return new TranslationError('CONFIG_INVALID', 'The request is too large for the provider. Translate a shorter text.', { status, reason: 'request-too-large' })
    }
    if (status >= 500) {
        return new TranslationError('PROVIDER_UNAVAILABLE', 'The provider is temporarily unavailable.', { status, retryable: true })
    }
    return new TranslationError('UNKNOWN', `The provider returned an unexpected response (${status}).`, { status, reason: 'unexpected-status' })
}

export function parseRetryAfter(value: string | null): number | undefined {
    if (value === null) {
        return undefined
    }
    const seconds = Number(value)
    if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.ceil(seconds)
    }
    const date = Date.parse(value)
    if (!Number.isNaN(date)) {
        return Math.max(0, Math.ceil((date - Date.now()) / 1000))
    }
    return undefined
}
