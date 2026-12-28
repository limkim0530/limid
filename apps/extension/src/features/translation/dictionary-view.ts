import { parseDictionaryDocument, type DictionaryDocument, type DictionarySectionKind, type DictionarySpan } from '@limid/core/speech'

export type { DictionarySpan }
export type DictionarySection = DictionarySectionKind
export type DictionaryView = DictionaryDocument

/** Exact arrived labels only; unresolved labels and degraded tails stay in `tail` without losing characters. */
export function dictionaryView(raw: string, complete: boolean): DictionaryView | undefined {
    return parseDictionaryDocument(raw, complete)
}

/** Record display only. Query, Copy, reopen, speech and persistence continue to receive raw. */
export function dictionaryRecordText(raw: string, wordLabel: string): string {
    const document = parseDictionaryDocument(raw, true)
    if (!document?.headword) return raw
    return raw.replace(/^([\s\r\n]*)Word(?:: |： ?)/, (_, leading: string) => leading + wordLabel)
}
