import { TranslationError } from '@limid/core'
import { TRANSLATION_RUNTIME_KEY, type TranslationRuntime } from './translation-runtime-api'

/** Installed classic scripts can be imported on later Worker wakes without dynamic import(). */
function getRuntime(): TranslationRuntime {
    const scope = globalThis as unknown as Record<string, unknown>
    if (!scope[TRANSLATION_RUNTIME_KEY]) {
        try { importScripts('translation-runtime.js') } catch {
            throw new TranslationError('CONFIG_INVALID', 'Translation unavailable. Reload the extension.', { reason: 'runtime-unavailable' })
        }
    }
    const runtime = scope[TRANSLATION_RUNTIME_KEY] as TranslationRuntime | undefined
    if (!runtime || typeof runtime.resolveLanguage !== 'function' || typeof runtime.normalizePreview !== 'function' || typeof runtime.previewPrompt !== 'function'
        || typeof runtime.recognize !== 'function') {
        throw new TranslationError('CONFIG_INVALID', 'Translation unavailable. Reload the extension.', { reason: 'runtime-unavailable' })
    }
    return runtime
}

export const translationRuntime: TranslationRuntime = {
    resolveLanguage: (input, translate, signal) => getRuntime().resolveLanguage(input, translate, signal),
    normalizePreview: text => getRuntime().normalizePreview(text),
    previewPrompt: input => getRuntime().previewPrompt(input),
    recognize: (port, deps) => getRuntime().recognize(port, deps),
}

/** Chrome only permits newly imported classic scripts during installation; register synchronously. */
export function prepareTranslationRuntime(): void {
    self.addEventListener('install', () => { getRuntime() })
}
