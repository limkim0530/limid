import { translationResolutionSchema, type TranslationResolution } from '@limid/contracts'
import type { StorageAreaLike } from '../platform/chrome/storage/chrome-settings-repository'

interface CachedTranslation { text: string; resolution: TranslationResolution }

const STORAGE_KEY = 'translationCache'
const MAX_ENTRIES = 16
const MAX_RESULT_LENGTH = 60_000

/** Session storage survives worker suspension and is inaccessible to content scripts. */
export function createTranslationResultCache(sessionArea: Pick<StorageAreaLike, 'get' | 'set'>) {
    let entries = new Map<string, CachedTranslation>()
    const ready = sessionArea.get(STORAGE_KEY).then(record => {
        const saved = record[STORAGE_KEY] as { formatVersion?: unknown; entries?: unknown } | undefined
        if (saved?.formatVersion !== 2 || !Array.isArray(saved.entries) || saved.entries.length > MAX_ENTRIES) return
        const current = new Map<string, CachedTranslation>()
        for (const raw of saved.entries as unknown[]) {
            if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== 'string' || !/^[a-f0-9]{64}$/.test(raw[0])) return
            const value = raw[1] as Partial<CachedTranslation> | undefined
            if (!value || typeof value.text !== 'string' || !value.text.trim() || value.text.length > MAX_RESULT_LENGTH) return
            const resolution = translationResolutionSchema.safeParse(value.resolution)
            if (!resolution.success) return
            current.set(raw[0], { text: value.text, resolution: resolution.data })
        }
        entries = current
    }).catch(() => undefined)
    let writing = Promise.resolve()
    return {
        get: async (key: string) => { await ready; return entries.get(key) },
        async save(key: string, entry: CachedTranslation): Promise<void> {
            if (!entry.text.trim() || entry.text.length > MAX_RESULT_LENGTH) return
            await ready
            entries.set(key, structuredClone(entry))
            if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value ?? key)
            const saved = { formatVersion: 2, entries: [...entries] }
            writing = writing.then(() => sessionArea.set({ [STORAGE_KEY]: saved })).catch(() => undefined)
            await writing
        },
    }
}

export type TranslationResultCache = ReturnType<typeof createTranslationResultCache>
