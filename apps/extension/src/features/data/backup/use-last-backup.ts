import { useEffect, useState } from 'react'
import type { LastBackupClient } from '../../../platform/chrome/runtime/backup-reminder-client'

/** The time of the last backup; `undefined` while it is unknown, also when it cannot be read. */
export function useLastBackup(client: LastBackupClient | undefined): { at: number | undefined } | undefined {
    const [last, setLast] = useState<{ at: number | undefined }>()
    useEffect(() => {
        if (!client) return
        let request = 0
        const load = (): void => {
            const current = ++request
            void client.load().then((at) => { if (current === request) setLast({ at }) }, () => undefined)
        }
        load()
        const stop = client.subscribe(load)
        return () => { request += 1; stop(); setLast(undefined) }
    }, [client])
    return last
}
