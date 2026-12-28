import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION } from '@limid/contracts/backup-limits'
import type { EncryptedKeys } from '@limid/contracts/backup-keys'
import { BACKUP_FILE_FORMAT, isNewerStored, upgradeStored, type StoredFormat } from '@limid/contracts/stored-formats'
import type { SyncBlock } from '@limid/contracts/sync'
import { TranslationError } from '@limid/core'
import type { Schema } from '../on-demand-script'

/**
 * A cloud file is a valid backup with one block, plus the keys of deleted
 * entries. What an older version wrote is upgraded first. Content this version
 * does not fully understand is refused: writing it back would drop what a newer
 * version added.
 */
const FIELDS = ['format', 'formatVersion', 'exportedAt', 'appVersion', 'includesApiKeys', 'deleted']

const newer = (): TranslationError => new TranslationError('CONFIG_INVALID', 'The cloud data comes from a newer version of the extension.', { reason: 'sync-cloud-newer' })
const invalid = (): TranslationError => new TranslationError('CONFIG_INVALID', 'The cloud file is damaged or not from this extension.', { reason: 'sync-cloud-invalid' })
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether the schema dropped a field at any depth. */
function hasUnknownField(raw: unknown, read: unknown): boolean {
    if (Array.isArray(raw)) return raw.some((item, index) => hasUnknownField(item, (read as unknown[])[index]))
    return isRecord(raw) && Object.entries(raw).some(([key, value]) => !isRecord(read) || !(key in read) || hasUnknownField(value, read[key]))
}

/** `format` is left out for a part whose version is that of the file. */
export function readKnown<T>(raw: unknown, schema: Schema<T>, format?: StoredFormat): T {
    if (format && isNewerStored(format, raw)) throw newer()
    const current = format ? upgradeStored(format, raw) : raw, parsed = schema.safeParse(current)
    if (!parsed.success) throw invalid()
    if (hasUnknownField(current, parsed.data)) throw newer()
    return parsed.data
}

/** Undefined for a missing or empty file, which some servers leave behind after an interrupted upload. */
export function readCloudFile(text: string | undefined, block: SyncBlock): { content: unknown; deleted: string[]; encryptedKeys: unknown } | undefined {
    if (text === undefined || text.trim() === '') return undefined
    let raw: unknown
    try { raw = JSON.parse(text) } catch { throw invalid() }
    if (!isRecord(raw) || raw.format !== BACKUP_FORMAT) throw invalid()
    if (isNewerStored(BACKUP_FILE_FORMAT, raw)) throw newer()
    raw = upgradeStored(BACKUP_FILE_FORMAT, raw)
    if (!isRecord(raw) || raw.formatVersion !== BACKUP_FORMAT_VERSION || raw[block] === undefined) throw invalid()
    if (Object.keys(raw).some((key) => key !== block && !FIELDS.includes(key) && !(key === 'encryptedKeys' && block === 'settings'))) throw newer()
    const { deleted = [], encryptedKeys } = raw
    if (!Array.isArray(deleted) || !deleted.every((key) => typeof key === 'string')) throw invalid()
    return { content: raw[block], deleted, encryptedKeys }
}

export function readCloudItems<T>(content: unknown, schema: Schema<T>, format: StoredFormat, limit: number): T[] {
    if (!Array.isArray(content)) throw invalid()
    if (content.length > limit) throw newer()
    return content.map((item) => readKnown(item, schema, format))
}

export function writeCloudFile(block: SyncBlock, content: unknown, header: { appVersion: string; time: number }, extra: { deleted?: readonly string[]; encryptedKeys?: EncryptedKeys | undefined }): string {
    return JSON.stringify({
        format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, exportedAt: new Date(header.time).toISOString(), appVersion: header.appVersion, includesApiKeys: extra.encryptedKeys !== undefined,
        [block]: content, ...extra,
    })
}
