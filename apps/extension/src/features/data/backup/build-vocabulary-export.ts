import { MAX_VOCABULARY_ITEMS, type VocabularyItemV1 } from '@limid/contracts'
import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup-limits'
import { backupExportError } from '@limid/contracts/backup-snapshot'
import { RequestError } from '../../../platform/chrome/runtime/request-error'

export const VOCABULARY_EXPORT_FORMATS = ['csv', 'anki'] as const
export type VocabularyExportFormat = (typeof VOCABULARY_EXPORT_FORMATS)[number]
export type VocabularyExportFields = Pick<VocabularyItemV1, 'term' | 'description'>

const invalid = (): RequestError => new RequestError(backupExportError('backup-export-invalid'))
const tooLarge = (): RequestError => new RequestError(backupExportError('backup-too-large'))
const arrayInput = (value: unknown): boolean => Array.isArray(value)

function checkFormat(format: VocabularyExportFormat): void {
    if (format !== 'csv' && format !== 'anki') throw invalid()
}

/** Protect only the CSV copy; Anki fields retain their original text. */
function spreadsheetText(value: string): string {
    // eslint-disable-next-line no-control-regex -- CSV protection deliberately skips the contract's leading C0 range.
    return !value.startsWith("'") && /^[\t\r\n]|^[\s\u0000-\u001f\u007f\ufeff]*[=+\-@]/u.test(value) ? `'${value}` : value
}

/** The local date is captured when the user starts the export. */
export function vocabularyExportFileName(date: Date, format: VocabularyExportFormat): string {
    checkFormat(format)
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `limid-vocabulary-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.${format === 'csv' ? 'csv' : 'txt'}`
}

/** Options-only UTF-8 fragments: no metadata, renderer, database or whole-file string. */
export async function buildVocabularyExportBlob(rows: readonly VocabularyExportFields[], format: VocabularyExportFormat, signal?: AbortSignal,
    yieldTask: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0))): Promise<Blob> {
    signal?.throwIfAborted()
    checkFormat(format)
    if (!arrayInput(rows)) throw invalid()
    if (rows.length > MAX_VOCABULARY_ITEMS) throw tooLarge()
    const encoder = new TextEncoder()
    const parts: BlobPart[] = []
    let bytes = 0
    let yieldedBytes = 0
    let pendingRows = 0
    const append = (text: string): void => {
        signal?.throwIfAborted()
        const encoded = encoder.encode(text)
        if (bytes + encoded.byteLength > MAX_BACKUP_FILE_BYTES) throw tooLarge()
        bytes += encoded.byteLength
        parts.push(encoded)
    }
    const quote = (text: string): string => `"${(format === 'csv' ? spreadsheetText(text) : text).replace(/"/g, '""')}"`
    append(format === 'csv' ? '\ufeffterm,description\r\n' : '#separator:Tab\r\n#html:false\r\n')
    for (const row of rows) {
        signal?.throwIfAborted()
        if (!row || typeof row.term !== 'string' || typeof row.description !== 'string') throw invalid()
        append(`${quote(row.term)}${format === 'csv' ? ',' : '\t'}${quote(row.description)}\r\n`)
        pendingRows += 1
        if (pendingRows >= 25 || bytes - yieldedBytes >= 1024 * 1024) {
            signal?.throwIfAborted()
            await yieldTask()
            signal?.throwIfAborted()
            pendingRows = 0
            yieldedBytes = bytes
        }
    }
    signal?.throwIfAborted()
    const blob = new Blob(parts, { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' })
    if (blob.size !== bytes || blob.size > MAX_BACKUP_FILE_BYTES) throw tooLarge()
    signal?.throwIfAborted()
    return blob
}
