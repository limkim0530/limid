import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { createTranslationRuntime } from '../src/background/translation-runtime'
import { TRANSLATION_RUNTIME_KEY } from '../src/background/translation-runtime-api'
import { createChromeLanguageDetector } from '../src/platform/chrome/chrome-language-detector'

export default defineUnlistedScript(() => {
    const detect = createChromeLanguageDetector((text, callback) => chrome.i18n.detectLanguage(text, callback), () => chrome.runtime.lastError)
    ;(globalThis as unknown as Record<string, unknown>)[TRANSLATION_RUNTIME_KEY] = createTranslationRuntime(detect)
})
