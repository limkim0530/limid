import type { HistoryItemV1, Settings, VocabularyItemV1 } from '@limid/contracts'
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, MAX_BACKUP_FILE_BYTES, readBackup, type BackupFileV1, type BackupKey, type EncryptedKeys } from '@limid/contracts/backup'
import { backupExportError } from '@limid/contracts/backup-snapshot'
import { RequestError } from '../../../platform/chrome/runtime/request-error'

/**
 * The Options page assembles the V1 file from saved settings and a completed
 * database snapshot. File schema/encoding never enters the Worker.
 */
export interface BackupInput {
    settings?: Settings | undefined
    history?: HistoryItemV1[] | undefined
    vocabulary?: VocabularyItemV1[] | undefined
    /** The keys of `settings`, already encrypted; without it the file carries none. */
    encryptedKeys?: EncryptedKeys | undefined
    exportedAt: Date
    appVersion: string
}

/** The keys to encrypt, each with the address it may be sent to. */
export function collectKeys(settings: Settings): BackupKey[] {
    return settings.providers.filter((provider) => provider.apiKey !== '').map(({ id, baseUrl, apiKey }) => ({ providerId: id, baseUrl, apiKey }))
}

/** The settings block never holds a key; every other provider field is written as saved. */
export function redactApiKeys(settings: Settings): Settings {
    return { ...settings, providers: settings.providers.map((provider) => ({ ...provider, apiKey: '' })) }
}

export function buildBackup(input: BackupInput): BackupFileV1 {
    const parsed = readBackup({
        format: BACKUP_FORMAT,
        formatVersion: BACKUP_FORMAT_VERSION,
        exportedAt: input.exportedAt.toISOString(),
        appVersion: input.appVersion,
        includesApiKeys: input.encryptedKeys !== undefined,
        ...(input.settings === undefined ? {} : { settings: input.settings }),
        ...(input.encryptedKeys ? { encryptedKeys: input.encryptedKeys } : {}),
        ...(input.history ? { history: input.history } : {}),
        ...(input.vocabulary ? { vocabulary: input.vocabulary } : {}),
    })
    if (!parsed.ok) throw new RequestError(backupExportError(parsed.reason === 'backup-too-large' ? 'backup-too-large' : 'backup-export-invalid'))
    const file = parsed.file
    // Validate a present Settings block before transforming keys; null is never an unselected block.
    if (file.settings) file.settings = redactApiKeys(file.settings)
    return file
}

/** `limid-backup-YYYY-MM-DD.json`, in the local date. */
export function backupFileName(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `limid-backup-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`
}

export function serializeBackup(file: BackupFileV1): string {
    return JSON.stringify(file, null, 2)
}

/** The extension's own version, for the file header; absent outside an extension page (tests). */
export function readAppVersion(): string {
    try {
        return chrome.runtime.getManifest().version
    } catch {
        return '0.0.0'
    }
}

/** Pretty JSON equivalent to JSON.stringify(file, null, 2), without another whole-file string. */
export async function buildBackupBlob(input: BackupFileV1, signal?: AbortSignal,
    yieldTask: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0))): Promise<Blob> {
    signal?.throwIfAborted()
    const parsed = readBackup(input)
    if (!parsed.ok) throw new RequestError(backupExportError(parsed.reason === 'backup-too-large' ? 'backup-too-large' : 'backup-export-invalid'))
    const file = parsed.file
    const encoder = new TextEncoder()
    const parts: BlobPart[] = []
    let bytes = 0
    let yieldedBytes = 0
    let rows = 0
    const append = (fragment: string): void => {
        signal?.throwIfAborted()
        const encoded = encoder.encode(fragment)
        if (bytes + encoded.byteLength > MAX_BACKUP_FILE_BYTES) throw new RequestError(backupExportError('backup-too-large'))
        bytes += encoded.byteLength
        parts.push(encoded)
    }
    const pause = async (): Promise<void> => {
        if (rows >= 25 || bytes - yieldedBytes >= 1024 * 1024) {
            signal?.throwIfAborted()
            await yieldTask()
            signal?.throwIfAborted()
            rows = 0
            yieldedBytes = bytes
        }
    }
    append('{')
    let first = true
    for (const [key, value] of Object.entries(file)) {
        if (value === undefined) continue
        append(`${first ? '\n' : ',\n'}  ${JSON.stringify(key)}: `)
        first = false
        if ((key === 'history' || key === 'vocabulary') && Array.isArray(value) && value.length) {
            append('[\n')
            for (let index = 0; index < value.length; index += 1) {
                append(`${index ? ',\n' : ''}    ${JSON.stringify(value[index], null, 2).replace(/\n/g, '\n    ')}`)
                rows += 1
                await pause()
            }
            append('\n  ]')
        } else {
            append(JSON.stringify(value, null, 2).replace(/\n/g, '\n  '))
        }
        await pause()
    }
    append('\n}')
    signal?.throwIfAborted()
    const blob = new Blob(parts, { type: 'application/json' })
    if (blob.size !== bytes || blob.size > MAX_BACKUP_FILE_BYTES) throw new RequestError(backupExportError('backup-too-large'))
    signal?.throwIfAborted()
    return blob
}

/** Trigger a download from the page itself; no `downloads` permission is involved. */
export function downloadBlob(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob)
    let anchor: HTMLAnchorElement | undefined
    let started = false
    try {
        anchor = document.createElement('a')
        anchor.href = url
        anchor.download = fileName
        anchor.rel = 'noopener'
        document.body.append(anchor)
        anchor.click()
        started = true
    } finally {
        anchor?.remove()
        // Immediate revoke on failure; defer normal revoke so the browser can start reading.
        if (started) setTimeout(() => URL.revokeObjectURL(url), 60_000)
        else URL.revokeObjectURL(url)
    }
}
