import type { LookupTicket } from './contextual-lookup-ui-api'

export const AUTO_LOOKUP_DELAY = 500
/** One pending intent, one last consumed key. Returning to ready never submits anything. */
export function createAutoLookupController(onWaiting: (waiting: boolean) => void = () => undefined) {
    let enabled = false, retired = false
    let pending: { ticket: LookupTicket; timer: ReturnType<typeof setTimeout> } | undefined
    let consumed: string | undefined
    const cancel = (): void => {
        const old = pending
        pending = undefined
        if (old) { clearTimeout(old.timer); onWaiting(false) }
    }
    return {
        setEnabled(value: boolean): void { if (!retired && enabled !== value) { enabled = value; cancel() } },
        arm(ticket: LookupTicket): boolean {
            if (retired || !enabled || ticket.key === consumed || !ticket.current()) return false
            if (pending?.ticket.key === ticket.key) return true
            cancel()
            const next = { ticket, timer: setTimeout(() => {
                if (pending !== next) return
                cancel()
                if (retired || !enabled || !ticket.current()) return
                consumed = ticket.key
                ticket.submit()
            }, AUTO_LOOKUP_DELAY) }
            pending = next
            onWaiting(true)
            return true
        },
        revalidate(): void { if (pending && !pending.ticket.current()) cancel() },
        cancel,
        retire(): void { if (retired) return; retired = true; enabled = false; cancel() },
    }
}
