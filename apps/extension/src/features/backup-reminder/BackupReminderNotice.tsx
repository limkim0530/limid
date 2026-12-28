import type { BackupReminderState } from '@limid/contracts/backup-reminder'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useLocale, useMessages } from '../../i18n/react'

const DAY_MS = 24 * 60 * 60_000

/** One notice at a time; a sync problem comes first, because the suggested backup may depend on it. */
export function BackupReminderNotice({ reminder, onOpen, onSnooze, onStop, now = Date.now }: { reminder: BackupReminderState; onOpen: () => void; onSnooze: () => void; onStop: () => void; now?: () => number }) {
    const t = useMessages(sidepanelMessages)
    const locale = useLocale()
    const { backedUpAt, changed, sync } = reminder
    const text = sync
        ? sync.problem === 'conflict' ? t.t('syncNotice.conflict')
            : sync.syncedAt === undefined ? t.t('syncNotice.never') : t.t('syncNotice.failed', { time: new Date(sync.syncedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })
        : backedUpAt === undefined ? changed === 0 ? t.t('backupReminder.never') : t.t('backupReminder.neither', { count: changed })
            : t.t('backupReminder.due', { count: changed, days: Math.floor((now() - backedUpAt) / DAY_MS) })
    return <div className="notice backup-reminder" role="status">
        <p>{text}</p>
        <div className="row"><button type="button" className="small" onClick={onOpen}>{t.t(sync ? 'syncNotice.open' : 'backupReminder.open')}</button><button type="button" className="quiet small" onClick={onSnooze}>{t.t(sync ? 'syncNotice.snooze' : 'backupReminder.snooze')}</button>
            {sync ? null : <button type="button" className="quiet small" onClick={onStop}>{t.t('backupReminder.stop')}</button>}</div>
    </div>
}
