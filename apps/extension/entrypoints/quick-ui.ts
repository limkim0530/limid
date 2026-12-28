import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { registerQuickUiApi } from '../src/features/quick-translation/quick-ui-api'
import { createQuickUiApi } from '../src/features/quick-translation/mount-quick-ui'

/**
 * Lazily loaded Quick UI bundle (React). Registered as a web-accessible
 * resource and imported by the Content Kernel on first click.
 */
export default defineUnlistedScript(() => {
    registerQuickUiApi(createQuickUiApi())
})
