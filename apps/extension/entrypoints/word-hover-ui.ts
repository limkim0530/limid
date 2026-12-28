import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { WORD_HOVER_KEY } from '../src/features/word-hover/word-hover-api'
import { mountWordHoverUi } from '../src/features/word-hover/mount-word-hover-ui'

export default defineUnlistedScript(() => {
    ;(globalThis as Record<string, unknown>)[WORD_HOVER_KEY] = { mount: mountWordHoverUi }
})
