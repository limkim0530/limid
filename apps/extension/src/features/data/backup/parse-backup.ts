import { isApiKeyMissing, settingsSchema, type Settings } from '@limid/contracts'
import { MAX_BACKUP_FILE_BYTES, readBackup, type BackupFileV1, type BackupKey, type BackupProblem } from '@limid/contracts/backup'
import { sameAddress } from '@limid/provider-clients/shared'

/**
 * Import side of the backup, before anything reaches the worker: size gate, JSON, identification and
 * schema, then the summary the user confirms and the settings block prepared for a regular save
 * (keys unlocked from the file or kept from the current settings).
 */
export interface BackupSummary {
    exportedAt: string
    appVersion: string
    keys: 'none' | 'plain' | 'encrypted'
    settings: boolean
    history: number | undefined
    vocabulary: number | undefined
}

export type ParsedBackup = { ok: true; file: BackupFileV1; summary: BackupSummary } | { ok: false; reason: BackupProblem }

export function summarizeBackup(file: BackupFileV1): BackupSummary {
    return {
        exportedAt: file.exportedAt,
        appVersion: file.appVersion,
        // The header flag is only a hint; what matters is whether a key is actually present.
        keys: file.encryptedKeys ? 'encrypted' : file.settings?.providers.some((provider) => provider.apiKey !== '') ? 'plain' : 'none',
        settings: file.settings !== undefined,
        history: file.history?.length,
        vocabulary: file.vocabulary?.length,
    }
}

export function parseBackupText(text: string): ParsedBackup {
    let raw: unknown
    try {
        raw = JSON.parse(text)
    } catch {
        return { ok: false, reason: 'backup-invalid' }
    }
    const read = readBackup(raw)
    return read.ok ? { ok: true, file: read.file, summary: summarizeBackup(read.file) } : read
}

/** Refuses oversized files before reading them; anything else is read as UTF-8 and parsed. */
export async function parseBackupFile(file: Pick<File, 'size' | 'text'>): Promise<ParsedBackup> {
    if (file.size > MAX_BACKUP_FILE_BYTES) return { ok: false, reason: 'backup-too-large' }
    let text: string
    try {
        text = await file.text()
    } catch {
        return { ok: false, reason: 'backup-invalid' }
    }
    return parseBackupText(text)
}

export interface PreparedSettings {
    settings: Settings
    /** Providers that cannot be used until the user enters their key. */
    missing: string[]
    /** Providers whose address differs from the one their key was encrypted with; the key is left out. */
    moved: string[]
}

/**
 * The settings block as it will be saved: the file's settings whole, at the
 * current revision. An empty key is filled from the unlocked keys of the file,
 * then from the current provider of the same id. Either key is used only at the
 * address it was stored with, so a changed file cannot send it elsewhere.
 */
export function prepareSettingsImport(fromFile: Settings, current: Settings, unlocked: readonly BackupKey[] = []): PreparedSettings {
    const moved: string[] = []
    const providers = fromFile.providers.map((provider) => {
        if (provider.apiKey !== '') return provider
        const key = unlocked.find((candidate) => candidate.providerId === provider.id)
        if (key && sameAddress(key.baseUrl, provider.baseUrl)) return { ...provider, apiKey: key.apiKey }
        const local = current.providers.find((candidate) => candidate.id === provider.id)
        if (local && local.apiKey !== '' && sameAddress(local.baseUrl, provider.baseUrl)) return { ...provider, apiKey: local.apiKey }
        if (key) moved.push(provider.name)
        return provider
    })
    return { settings: settingsSchema.parse({ ...fromFile, providers, revision: current.revision }), missing: providers.filter(isApiKeyMissing).map((provider) => provider.name), moved }
}
