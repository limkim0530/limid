/**
 * Formats of the data a user keeps, and how older ones become the current one. They start with the first published
 * version. A change that makes older data invalid or gives it another meaning raises the version and lists a step; only
 * a new optional field needs neither.
 *
 * Published as the `@limid/contracts/stored-formats` subpath and free
 * of schemas, so that the worker's scripts can use it on their own.
 */
type StoredValue = Record<string, unknown>

export interface StoredFormat {
    /** Where a value says which version it is. */
    readonly key: 'schemaVersion' | 'formatVersion' | 'version'
    readonly version: number
    /**
     * By the version they start from; each returns a new value of the next one, whose version is filled in here. A
     * published step stays for good: a backup file may be years old.
     */
    readonly steps: Record<number, (old: StoredValue) => StoredValue>
}

export const SETTINGS_FORMAT: StoredFormat = { key: 'schemaVersion', version: 3, steps: {} }
/** A new version of these two also needs a step for the rows in the database. */
export const HISTORY_FORMAT: StoredFormat = { key: 'schemaVersion', version: 1, steps: {} }
export const VOCABULARY_FORMAT: StoredFormat = { key: 'schemaVersion', version: 1, steps: {} }
/** What surrounds the parts of a backup or a cloud file, encrypted keys included. */
export const BACKUP_FILE_FORMAT: StoredFormat = { key: 'formatVersion', version: 2, steps: {} }
export const SYNC_FORMAT: StoredFormat = { key: 'version', version: 1, steps: {} }

/**
 * The value in the current version. It never throws: what is newer, damaged or
 * has no step comes back as it was, and its schema refuses it as before.
 */
export function upgradeStored({ key, version, steps }: StoredFormat, raw: unknown): unknown {
    try {
        let value = raw as StoredValue | undefined
        for (;;) {
            const from = value?.[key]
            const step = typeof from === 'number' && from < version ? steps[from] : undefined
            if (!value || !step) return value
            value = { ...step(value), [key]: from as number + 1 }
        }
    } catch {
        return raw
    }
}

export function isNewerStored({ key, version }: StoredFormat, raw: unknown): boolean {
    const found = (raw as StoredValue | null | undefined)?.[key]
    return typeof found === 'number' && found > version
}
