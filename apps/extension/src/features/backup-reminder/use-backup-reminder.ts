import type { BackupReminderState } from '@limid/contracts/backup-reminder'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BackupReminderClient } from '../../platform/chrome/runtime/backup-reminder-client'

/** What to point out, if anything. A failed read shows nothing: a reminder must never get in the way. */
export function useBackupReminder(client: BackupReminderClient | undefined): { reminder: BackupReminderState | undefined; snooze: () => void; stop: () => void } {
    const [reminder, setReminder] = useState<BackupReminderState>()
    const latest = useRef(0)
    useEffect(() => {
        if (!client) return
        const check = (): void => {
            const request = ++latest.current
            void client.check().then((state) => { if (latest.current === request) setReminder(state.due || state.sync ? state : undefined) }, () => undefined)
        }
        check()
        const stop = client.subscribe(check)
        return () => { latest.current += 1; stop(); setReminder(undefined) }
    }, [client])
    const ofSync = reminder?.sync !== undefined
    const hide = useCallback((answer: 'snooze' | 'snoozeSync' | 'stop'): void => {
        latest.current += 1
        setReminder(undefined)
        void client?.[answer]().catch(() => undefined)
    }, [client])
    return { reminder, snooze: () => hide(ofSync ? 'snoozeSync' : 'snooze'), stop: () => hide('stop') }
}
