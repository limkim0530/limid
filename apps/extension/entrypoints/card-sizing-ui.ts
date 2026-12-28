import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { CARD_SIZING_UI_KEY } from '../src/features/quick-translation/card-sizing-ui-api'
import { mountCardSizingUi } from '../src/features/quick-translation/mount-card-sizing-ui'

export default defineUnlistedScript(() => {
    ;(globalThis as Record<string, unknown>)[CARD_SIZING_UI_KEY] = { mount: mountCardSizingUi }
})
