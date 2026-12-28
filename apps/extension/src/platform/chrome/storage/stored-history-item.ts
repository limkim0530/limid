import { historyItemV1Schema, type HistoryItemV1 } from '@limid/contracts'

/** Worker-only numeric projection: IndexedDB cannot index the public boolean. */
export type StoredHistoryItem = HistoryItemV1 & { favoriteKey: 0 | 1 }

export function toStoredHistoryItem(item: HistoryItemV1): StoredHistoryItem {
    const parsed = historyItemV1Schema.parse(item)
    return { ...parsed, favoriteKey: parsed.favorite ? 1 : 0 }
}

/** Validate the whole current row and return only the public Schema's fields. */
export function readStoredHistoryItem(raw: unknown): HistoryItemV1 {
    const item = historyItemV1Schema.parse(raw)
    const key = (raw as { favoriteKey?: unknown }).favoriteKey
    if (key !== (item.favorite ? 1 : 0)) throw new Error('Invalid history favorite projection')
    return item
}
