import type { RecognitionLanguage } from '@limid/contracts'
import type { Size } from './image'

export type { RecognitionLanguage }

export interface Reading {
    text: string
    /** The model stopped at its output limit. */
    truncated?: true | undefined
}

/**
 * One way to read a picture: on this device, or a configured model through the Service Worker.
 * Each prepares the selection its own way. Nothing falls back from one to the other.
 */
export interface RecognitionEngine {
    /** Ends local recognition. A request to a model is ended by the Worker instead. */
    timeoutMs?: number
    /** The pixels to draw a selection of this size on. */
    size: (selection: Size) => Size
    encode: (canvas: OffscreenCanvas) => Promise<Blob>
    recognize: (image: Blob, signal: AbortSignal) => Promise<Reading>
}
