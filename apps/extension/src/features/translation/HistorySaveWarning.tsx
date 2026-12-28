import type { HistoryWarning } from '@limid/contracts'
import { commonMessages } from '../../i18n/messages/common'
import { useMessages } from '../../i18n/react'

/** A completed result remains usable; this status describes only its history save. */
export function HistorySaveWarning({ warning }: { warning: HistoryWarning | undefined }) {
    const t = useMessages(commonMessages)
    return warning ? <p className="history-save-warning" role="status">{t.t(warning === 'history-capacity' ? 'history.saveCapacity' : 'history.saveFailed')}</p> : null
}
