import { HISTORY_MAX_ITEMS, type HistoryItemV1 } from '@limid/contracts'

/** Stars consume the automatic target but are never removed to reach it. */
export function historyRetentionBudget(maxItems: number, favoriteCount: number) {
    const target = Math.min(maxItems, HISTORY_MAX_ITEMS)
    return {
        ordinaryBudget: Math.max(0, target - favoriteCount),
        effectiveTarget: Math.max(target, favoriteCount),
    }
}

/** Result recency and star union are separate decisions, including equal-time imports. */
export function mergeHistoryDecision(local: Pick<HistoryItemV1, 'updatedAt' | 'favorite'>, incoming: Pick<HistoryItemV1, 'updatedAt' | 'favorite'>) {
    const source = incoming.updatedAt > local.updatedAt ? 'incoming' : 'local'
    const favorite = local.favorite || incoming.favorite
    return { source, favorite, changed: source === 'incoming' || favorite !== local.favorite }
}
