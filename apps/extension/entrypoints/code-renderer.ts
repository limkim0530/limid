import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { codeRenderer } from '../src/features/markdown/renderers/code-renderer'
import { CODE_RENDERER_KEY } from '../src/features/markdown/renderers/renderer-api'

export default defineUnlistedScript(() => {
    ;(globalThis as Record<string, unknown>)[CODE_RENDERER_KEY] = codeRenderer
})
