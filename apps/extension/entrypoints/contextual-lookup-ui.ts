import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script'
import { CONTEXTUAL_LOOKUP_UI_KEY } from '../src/features/contextual-lookup/contextual-lookup-ui-api'
import { mountContextualLookupUi } from '../src/features/contextual-lookup/mount-contextual-lookup-ui'

export default defineUnlistedScript(() => {
    ;(globalThis as Record<string, unknown>)[CONTEXTUAL_LOOKUP_UI_KEY] = { mount: mountContextualLookupUi }
})
