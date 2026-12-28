import type { PublicError } from '@limid/contracts'

/**
 * The one error type the runtime clients throw for a worker `error` reply or a
 * malformed response. It carries the `PublicError` so the UI can localize by
 * code and sub-code; `message` stays the English text for logs and tests.
 */
export class RequestError extends Error {
    constructor(readonly error: PublicError) {
        super(error.message)
        this.name = 'RequestError'
    }
}

/** A reply that failed the structural or schema guard. */
export function invalidResponse(message: string): RequestError {
    return new RequestError({ code: 'UNKNOWN', message, retryable: true, reason: 'invalid-response' })
}
