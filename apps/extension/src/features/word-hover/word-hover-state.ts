export type WordPreviewFailure = 'unavailable' | 'disabled' | 'settings' | 'busy' | 'timeout' | 'config'
import type { TranslationLanguage } from './word-hover-api'
export type WordPreviewCacheValue = { kind: 'ready'; canonical: string; language?: TranslationLanguage } | { kind: 'failed'; reason: WordPreviewFailure }
export const WORD_PREVIEW_CACHE_LIMIT = { entries: 64, units: 200_000 }

/** Each result owner gets its own LRU. Both keys and safe values count toward the UTF-16 budget. */
export function createWordPreviewCache(limit = WORD_PREVIEW_CACHE_LIMIT) {
    const entries = new Map<string, WordPreviewCacheValue>()
    let units = 0
    const cost = (key: string, value: WordPreviewCacheValue): number => key.length + (value.kind === 'ready' ? value.canonical.length + (value.language ? JSON.stringify(value.language).length : 0) : value.reason.length)
    return {
        get size(): number { return entries.size },
        get units(): number { return units },
        get(key: string): WordPreviewCacheValue | undefined {
            const value = entries.get(key)
            if (value) { entries.delete(key); entries.set(key, value) }
            return value
        },
        set(key: string, value: WordPreviewCacheValue): void {
            const previous = entries.get(key)
            if (previous) { units -= cost(key, previous); entries.delete(key) }
            entries.set(key, value)
            units += cost(key, value)
            while (entries.size > limit.entries || units > limit.units) {
                const first = entries.entries().next().value
                if (!first) break
                entries.delete(first[0]); units -= cost(first[0], first[1])
            }
        },
        clear(): void { entries.clear(); units = 0 },
    }
}
