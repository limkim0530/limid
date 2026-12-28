import { resolveTranslationLanguage } from '@limid/core/language'
import { encodeWordPreview, parseWordPreview } from '@limid/core/word-lookup'
import { buildWordPreviewPrompt } from '@limid/core/word-preview-prompt'
import type { LanguageDetector } from '../platform/chrome/chrome-language-detector'
import { handleRecognitionPort } from './recognition-port-handler'
import type { TranslationRuntime } from './translation-runtime-api'

/** Runs only inside the Worker. Storage, provider clients and `fetch` come from the caller, never from here. */
export function createTranslationRuntime(detect: LanguageDetector): TranslationRuntime {
    return {
        previewPrompt: buildWordPreviewPrompt,
        recognize: handleRecognitionPort,
        async resolveLanguage(input, translate, signal) {
            signal.throwIfAborted()
            const detection = translate && input.sourceLanguage === 'auto' && input.targetLanguage === 'auto'
                ? await detect(input.text, signal) : {}
            signal.throwIfAborted()
            return resolveTranslationLanguage(input, translate, detection)
        },
        normalizePreview(text) {
            const value = parseWordPreview(text)
            return value && encodeWordPreview(value)
        },
    }
}
