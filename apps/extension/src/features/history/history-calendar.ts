import type { HistoryItemV1 } from '@limid/contracts'

function localDay(timestamp: number): number {
    return new Date(timestamp).setHours(0, 0, 0, 0)
}

export function historyCalendar(items: readonly HistoryItemV1[], now: number) {
    const today = localDay(now)
    const yesterday = new Date(today)
    yesterday.setDate(yesterday.getDate() - 1)
    const groups = new Map<number, { day: number; relative: 'today' | 'yesterday' | undefined; items: HistoryItemV1[] }>()
    for (const item of items) {
        const day = localDay(item.updatedAt)
        let group = groups.get(day)
        if (!group) {
            group = { day, relative: day === today ? 'today' : day === yesterday.getTime() ? 'yesterday' : undefined, items: [] }
            groups.set(day, group)
        }
        group.items.push(item)
    }
    return groups.values()
}
