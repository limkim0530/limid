import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { mathRenderer } from '../src/features/markdown/renderers/math-renderer'
import { MATH_RENDERER_KEY } from '../src/features/markdown/renderers/renderer-api'

export default defineUnlistedScript(() => {
    ;(globalThis as Record<string, unknown>)[MATH_RENDERER_KEY] = mathRenderer
})
