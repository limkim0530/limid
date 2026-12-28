import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { createMatchClient } from '../src/features/vocabulary-highlight/match-client'
import { mountVocabularyHighlight } from '../src/features/vocabulary-highlight/mount-vocabulary-highlight'
import { VOCABULARY_HIGHLIGHT_KEY, type VocabularyHighlightApi } from '../src/features/vocabulary-highlight/vocabulary-highlight-api'

/** Loaded by the Content Kernel only while marking saved words is on. */
export default defineUnlistedScript(() => {
    const api: VocabularyHighlightApi = {
        mount: (appearance) => mountVocabularyHighlight({
            ...appearance,
            match: createMatchClient((message) => chrome.runtime.sendMessage(message)),
            detectLanguage: (text) => chrome.i18n.detectLanguage(text),
        }),
    }
    ;(globalThis as Record<string, unknown>)[VOCABULARY_HIGHLIGHT_KEY] = api
})
