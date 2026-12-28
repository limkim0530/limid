/** What the Content Kernel knows about the on-demand script: its key and this small surface. */
export const VOCABULARY_HIGHLIGHT_KEY = '_vocabularyHighlight'

export interface VocabularyHighlightAppearance {
    /** The user's own accent color, or null for the default. */
    accentColor: string | null
}

export interface VocabularyHighlightHandle {
    /** The page, the vocabulary or the settings changed: find every word again. Marks stay until the new result arrives. */
    refresh(appearance: VocabularyHighlightAppearance): void
    /** Removes every mark and stops observing the page. */
    stop(): void
}

export interface VocabularyHighlightApi {
    mount(appearance: VocabularyHighlightAppearance): VocabularyHighlightHandle
}

export function readVocabularyHighlightApi(): VocabularyHighlightApi | undefined {
    const api = (globalThis as Record<string, unknown>)[VOCABULARY_HIGHLIGHT_KEY] as VocabularyHighlightApi | undefined
    return api && typeof api.mount === 'function' ? api : undefined
}
