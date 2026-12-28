import { DIAGNOSTICS_STORAGE_KEY, diagnosticRecordSchema, type DiagnosticRecord } from '@limid/contracts/diagnostics'
import type { StorageChangeEvents } from './storage-changes'

/** Settings page: reads what the worker recorded in this browser session. It never writes. */
export interface DiagnosticsClient {
    load: () => Promise<DiagnosticRecord[]>
    subscribe: (listener: () => void) => () => void
}

export function createDiagnosticsClient(area: { get: (key: string) => Promise<Record<string, unknown>> } = chrome.storage.session, events: StorageChangeEvents = chrome.storage.onChanged): DiagnosticsClient {
    return {
        async load() {
            const stored = (await area.get(DIAGNOSTICS_STORAGE_KEY))[DIAGNOSTICS_STORAGE_KEY]
            return Array.isArray(stored) ? stored.flatMap((record) => diagnosticRecordSchema.safeParse(record).data ?? []) : []
        },
        subscribe(listener) {
            const changed = (changes: Record<string, unknown>, name: string): void => { if (name === 'session' && DIAGNOSTICS_STORAGE_KEY in changes) listener() }
            events.addListener(changed)
            return () => events.removeListener(changed)
        },
    }
}
