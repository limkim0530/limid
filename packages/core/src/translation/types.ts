import type { ContextualLookupRange, PublicError, PublicErrorCode, TokenUsage } from '@limid/contracts'

/** A BCP 47 tag, or the literal `'auto'` for detection by the model. */
export type SourceLanguage = string

export interface TranslationInput {
    text: string
    sourceLanguage: SourceLanguage
    targetLanguage: string
    contextualLookup?: ContextualLookupRange | undefined
    wordLookup?: 'preview' | 'details' | undefined
}

export interface ChatMessage {
    role: 'system' | 'user' | 'assistant'
    content: string
    /** One picture sent before the text of a `user` message; `data` is base64 without a prefix. */
    image?: { mimeType: string; data: string }
}

export interface ChatRequest {
    messages: ChatMessage[]
}

/**
 * `truncated` is set when the provider stopped at its output limit; the use
 * case still reports `completed` and the worker only logs it.
 */
export type ChatEvent = { type: 'delta'; text: string } | { type: 'completed'; usage?: TokenUsage; truncated?: boolean }

/**
 * Minimal structural view of AbortSignal so Core compiles without DOM or
 * WebWorker libs. Real AbortSignal instances satisfy it.
 */
export interface AbortSignalLike {
    readonly aborted: boolean
    readonly reason: unknown
    addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
    removeEventListener(type: 'abort', listener: () => void): void
}

/** Narrow port: the only thing the translation use case needs from a provider. */
export interface ChatGateway {
    stream(request: ChatRequest, signal: AbortSignalLike): AsyncIterable<ChatEvent>
}

export type TranslationEvent =
    | { type: 'started' }
    | { type: 'delta'; text: string }
    | { type: 'completed'; text: string; usage?: TokenUsage }
    | { type: 'failed'; error: PublicError }
    | { type: 'cancelled' }

export type { PublicErrorCode, TokenUsage }
