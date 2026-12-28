import type { RecognitionStart, RecognitionWorkerMessage } from '@limid/contracts/recognition'
import { isObject, parsePublicError } from './page-settings-parser'
import { invalidResponse, RequestError } from './request-error'

/** Structural subset of `chrome.runtime.Port`. */
export interface RecognitionPort {
    postMessage(message: RecognitionStart): void
    disconnect(): void
    onMessage: { addListener(callback: (message: unknown) => void): void }
    onDisconnect: { addListener(callback: () => void): void }
}

/** Opens one `recognition.v1` port. */
export type RecognitionConnect = () => RecognitionPort

/** Structural, like the area overlay's other replies: a schema import would put zod into its page. A test asserts both agree. */
export function parseRecognitionMessage(raw: unknown): RecognitionWorkerMessage | undefined {
    if (!isObject(raw) || raw.version !== 1 || !isObject(raw.payload)) return undefined
    const { text, truncated } = raw.payload
    if (raw.type === 'recognition.completed' && typeof text === 'string' && (truncated === undefined || truncated === true)) {
        return { version: 1, type: 'recognition.completed', payload: { text, ...(truncated ? { truncated } : {}) } }
    }
    const error = raw.type === 'recognition.failed' ? parsePublicError(raw.payload.error) : undefined
    return error && { version: 1, type: 'recognition.failed', payload: { error } }
}

/** Sends one picture on its own port. Aborting closes the port, which cancels the request in the Worker. */
export function requestRecognition(connect: RecognitionConnect, payload: RecognitionStart['payload'], signal: AbortSignal): Promise<Extract<RecognitionWorkerMessage, { type: 'recognition.completed' }>['payload']> {
    return new Promise((resolve, reject) => {
        // The Worker stopped or the extension was reloaded: the picture is never sent again by itself.
        const lost = (): void => reject(new RequestError({ code: 'STREAM_INTERRUPTED', message: 'Lost the connection to the extension. Please try again.', retryable: true, reason: 'port-lost' }))
        try {
            const port = connect()
            port.onDisconnect.addListener(lost)
            port.onMessage.addListener((raw) => {
                const message = parseRecognitionMessage(raw)
                if (message?.type === 'recognition.completed') resolve(message.payload)
                else reject(message ? new RequestError(message.payload.error) : invalidResponse('The extension returned an unexpected response.'))
                port.disconnect()
            })
            signal.addEventListener('abort', () => port.disconnect(), { once: true })
            port.postMessage({ version: 1, type: 'recognition.start', payload })
        } catch { lost() }
    })
}
