import type { PublicError } from '@limid/contracts'
import { DIAGNOSTICS_STORAGE_KEY, MAX_DIAGNOSTICS, type DiagnosticRecord } from '@limid/contracts/diagnostics'

/**
 * Never carries API keys, headers, addresses, source text, translations or raw
 * provider payloads. Production keeps failures only; events about what went
 * well are for development.
 */
export interface DiagnosticEvent {
    event: string
    /** About what went well: only for the console of a development build, never stored. */
    dev?: true
    requestId?: string
    durationMs?: number
    /** Only its code, sub-code and status are kept. */
    error?: PublicError
    protocol?: string | undefined
    /** A short technical word or list, see `SAFE_DETAIL`. */
    detail?: string
}

export type DiagnosticLogger = (event: DiagnosticEvent) => void

export const consoleDiagnostics: DiagnosticLogger = (event) => {
    console.debug('[limid]', event)
}

export const silentDiagnostics: DiagnosticLogger = () => {
    /* no-op */
}

/** Anything with a space or a letter outside ASCII could be somebody's text and is dropped. */
const SAFE_DETAIL = /^[\w.:;,$/-]{1,300}$/

/** Keeps the latest events for the settings page. Writing one never fails or delays what it is about. */
export function createSessionDiagnostics(area: { get: (key: string) => Promise<Record<string, unknown>>; set: (items: Record<string, unknown>) => Promise<void> }, now: () => number = Date.now): DiagnosticLogger {
    let last: Promise<unknown> = Promise.resolve()
    return ({ event, error, protocol, detail, durationMs }) => {
        const text = [event, error?.code, error?.reason, error?.status && `HTTP ${error.status}`, protocol, detail && SAFE_DETAIL.test(detail) && detail].filter(Boolean).join(' ')
        const record: DiagnosticRecord = { at: now(), text, ...(durationMs === undefined ? {} : { ms: durationMs }) }
        last = last.then(async () => {
            const stored = (await area.get(DIAGNOSTICS_STORAGE_KEY))[DIAGNOSTICS_STORAGE_KEY]
            const records = Array.isArray(stored) ? stored as DiagnosticRecord[] : []
            const previous = records.at(-1)
            if (previous?.text === text) records.splice(-1, 1, { ...record, count: (previous.count ?? 1) + 1 })
            else records.push(record)
            await area.set({ [DIAGNOSTICS_STORAGE_KEY]: records.slice(-MAX_DIAGNOSTICS) })
        }).catch(() => undefined)
    }
}
