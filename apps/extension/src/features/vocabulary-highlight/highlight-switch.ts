import type { SitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { VocabularyHighlightApi, VocabularyHighlightAppearance, VocabularyHighlightHandle } from './vocabulary-highlight-api'

export interface HighlightSwitch {
    /** Called with every policy the page applies; an equal policy also means "look again". */
    apply(policy: Pick<SitePolicy, 'enabled' | 'highlight' | 'appearance'>): void
    stop(): void
}

/** Marking runs only while the page is enabled and the setting is on; the script is not loaded before that. */
export function createHighlightSwitch(load: () => Promise<VocabularyHighlightApi>): HighlightSwitch {
    let wanted: VocabularyHighlightAppearance | undefined
    let handle: VocabularyHighlightHandle | undefined
    let loading = false
    const stop = (): void => {
        wanted = undefined
        handle?.stop()
        handle = undefined
    }
    return {
        stop,
        apply({ enabled, highlight, appearance }) {
            if (!enabled || !highlight) {
                stop()
                return
            }
            wanted = { accentColor: appearance.accentColor }
            if (handle) {
                handle.refresh(wanted)
                return
            }
            if (loading) return
            loading = true
            void load().then((api) => {
                // Turned off while loading: nothing was started, so nothing has to be removed.
                if (wanted) handle = api.mount(wanted)
            }).catch(() => undefined).finally(() => { loading = false })
        },
    }
}
