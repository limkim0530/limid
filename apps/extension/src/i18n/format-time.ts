import type { CommonMessages } from './messages/common'
import type { Translator } from './translator'

/** Compact relative time for history and vocabulary entries; older entries fall back to the locale date. */
export function formatRelativeTime(timestamp: number, now: number, t: Translator<CommonMessages>): string {
    const seconds = Math.max(0, Math.round((now - timestamp) / 1000))
    if (seconds < 45) return t.t('time.justNow')
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return t.t('time.minutesAgo', { count: minutes })
    const hours = Math.round(minutes / 60)
    if (hours < 24) return t.t('time.hoursAgo', { count: hours })
    const days = Math.round(hours / 24)
    if (days < 7) return t.t('time.daysAgo', { count: days })
    return new Date(timestamp).toLocaleDateString(t.locale)
}
