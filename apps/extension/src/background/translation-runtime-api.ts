import type { TranslationLanguage, TranslationStartMessageV1 } from '@limid/contracts'
import type { ChatMessage, TranslationInput } from '@limid/core'
import type { RecognitionPortDeps, RecognitionPortLike } from './recognition-port-handler'

export const TRANSLATION_RUNTIME_KEY = '_translation'
export interface TranslationRuntime {
    resolveLanguage(input: TranslationStartMessageV1['payload'], translate: boolean, signal: AbortSignal): Promise<TranslationLanguage>
    normalizePreview(text: string): string | undefined
    previewPrompt(input: TranslationInput): ChatMessage[]
    /** Serves one `recognition.v1` port. */
    recognize(port: RecognitionPortLike, deps: RecognitionPortDeps): void
}
