import type { DiagnosticRecord } from '@limid/contracts/diagnostics'

export interface DiagnosticReportContext { version: string; userAgent: string; locale: string }

/** What "Copy" puts on the clipboard. It is for the developer, so it stays in English; the latest failure comes first. */
export function diagnosticReport(records: readonly DiagnosticRecord[], { version, userAgent, locale }: DiagnosticReportContext): string {
    return [
        `Limid ${version}`,
        userAgent,
        `Interface language: ${locale}`,
        '',
        records.length ? 'Failures in this browser session, latest first (UTC):' : 'No failures in this browser session.',
        ...records.map(({ at, text, ms, count }) => [new Date(at).toISOString(), text, ms !== undefined && `${ms} ms`, count !== undefined && `x${count}`].filter(Boolean).join(' ')).reverse(),
    ].join('\n')
}
