import { QUICK_CARD_POSITION_STORAGE_KEY, storedQuickCardPositionSchema, type QuickCardPosition } from '@limid/contracts'
import type { StorageAreaLike } from './chrome-settings-repository'

/**
 * Remembered selection card position. Lives in `storage.local` under its own
 * key next to `settings`; only the worker writes it. It is UI state: the
 * settings revision, the JSON backup and "Reset all settings" never touch it.
 *
 * A corrupt value reads as "nothing saved" (reported, never thrown), the same
 * way as the capability catalog cache, so a bad write can never break the card.
 */
export interface QuickCardPositionRepository {
    load(): Promise<QuickCardPosition | undefined>
    save(position: QuickCardPosition): Promise<void>
    /** Fires after the stored value changed, from any context. */
    subscribe(listener: () => void): () => void
}

export interface ChromeQuickCardPositionRepositoryOptions {
    /** Called when the stored value fails validation; receives only schema issue paths. */
    onInvalid?: (issues: string[]) => void
}

export function createChromeQuickCardPositionRepository(area: StorageAreaLike, options: ChromeQuickCardPositionRepositoryOptions = {}): QuickCardPositionRepository {
    return {
        async load() {
            const items = await area.get(QUICK_CARD_POSITION_STORAGE_KEY)
            const raw = items[QUICK_CARD_POSITION_STORAGE_KEY]
            if (raw === undefined) return undefined
            const parsed = storedQuickCardPositionSchema.safeParse(raw)
            if (!parsed.success) {
                options.onInvalid?.(parsed.error.issues.slice(0, 3).map((issue) => issue.path.join('.') || '<root>'))
                return undefined
            }
            return { x: parsed.data.x, y: parsed.data.y }
        },
        async save(position) {
            await area.set({ [QUICK_CARD_POSITION_STORAGE_KEY]: storedQuickCardPositionSchema.parse({ version: 1, ...position }) })
        },
        subscribe(listener) {
            const callback = (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>): void => {
                if (QUICK_CARD_POSITION_STORAGE_KEY in changes) listener()
            }
            area.onChanged.addListener(callback)
            return () => area.onChanged.removeListener(callback)
        },
    }
}
