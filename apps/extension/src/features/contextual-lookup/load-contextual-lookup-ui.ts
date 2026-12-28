import { timedUiLoader } from '../markdown/renderers/load-renderer'
import { CONTEXTUAL_LOOKUP_UI_KEY, type ContextualLookupUiApi } from './contextual-lookup-ui-api'

export const loadContextualLookupUi = timedUiLoader<ContextualLookupUiApi>(CONTEXTUAL_LOOKUP_UI_KEY, '/contextual-lookup-ui.js', value => {
    const api = value as ContextualLookupUiApi | undefined
    return typeof api?.mount === 'function' ? api : undefined
})
