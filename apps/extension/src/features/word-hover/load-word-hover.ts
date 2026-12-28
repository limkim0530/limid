import { timedUiLoader } from '../markdown/renderers/load-renderer'
import { WORD_HOVER_KEY, type WordHoverApi } from './word-hover-api'

/** Existing isolated extension-URL loader; only this optional UI has a five-second deadline. */
export const loadWordHover = timedUiLoader<WordHoverApi>(WORD_HOVER_KEY, '/word-hover-ui.js', value => {
    const api = value as WordHoverApi | undefined
    return typeof api?.mount === 'function' ? api : undefined
})
