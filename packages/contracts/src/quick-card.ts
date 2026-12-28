import * as z from 'zod/mini'

/**
 * Remembered selection card position. The Quick UI reports the edge anchor
 * nearest to where the card was dragged; the worker validates it and keeps it
 * under its own `storage.local` key. It is UI state, not a setting: writing it
 * leaves the settings revision alone, and it is neither part of the JSON backup
 * nor removed by "Reset all settings".
 *
 * Only the worker and the Options side use these schemas at runtime. The
 * Content Kernel and the Quick UI import types only and mirror the limit,
 * which a test keeps equal.
 */
export const QUICK_CARD_POSITION_STORAGE_KEY = 'quickCardPosition' as const
/** Integer CSS pixels from the chosen viewport edge. */
export const MAX_QUICK_CARD_OFFSET = 10_000

const offsetSchema = z.int().check(z.minimum(0), z.maximum(MAX_QUICK_CARD_OFFSET))

export const quickCardPositionSchema = z.object({
    x: z.object({ edge: z.enum(['left', 'right']), offset: offsetSchema }),
    y: z.object({ edge: z.enum(['top', 'bottom']), offset: offsetSchema }),
})

export type QuickCardPosition = z.infer<typeof quickCardPositionSchema>

export const storedQuickCardPositionSchema = z.extend(quickCardPositionSchema, { version: z.literal(1) })

export type StoredQuickCardPosition = z.infer<typeof storedQuickCardPositionSchema>
