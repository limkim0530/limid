import { parseStoredSettings, SETTINGS_STORAGE_KEY, settingsSchema, SettingsConflictError, type Settings } from '@limid/contracts'
import { TranslationError } from '@limid/core'

/**
 * Trusted settings storage. Only extension pages and the service worker may
 * use this; the Content Kernel gets a redacted projection over messaging.
 */
export interface SettingsRepository {
    load(): Promise<Settings>
    save(settings: Settings): Promise<void>
    /** Removes the stored key; the next load yields the defaults. Works when the stored value is unreadable. */
    reset(): Promise<void>
    /** `previous` is the stored value before the change (the defaults when nothing was stored) or undefined when it was unreadable. */
    subscribe(listener: (settings: Settings, previous: Settings | undefined) => void): () => void
}

/** Structural subset of `chrome.storage.StorageArea` we depend on. */
export interface StorageAreaLike {
    get(keys: string): Promise<Record<string, unknown>>
    set(items: Record<string, unknown>): Promise<void>
    remove(keys: string): Promise<void>
    onChanged: {
        addListener(callback: (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>) => void): void
        removeListener(callback: (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>) => void): void
    }
}

export interface ChromeSettingsRepositoryOptions {
    /** Called when stored data fails schema validation, with its version number: an older one means that the upgrade failed. Never receives secrets. */
    onInvalid?: (version: string) => void
}

export { SettingsConflictError }

export function createChromeSettingsRepository(area: StorageAreaLike, options: ChromeSettingsRepositoryOptions = {}): SettingsRepository {
    const parse = (raw: unknown): Settings => {
        try {
            return parseStoredSettings(raw)
        } catch {
            options.onInvalid?.(`v${Number((raw as { schemaVersion?: unknown } | null)?.schemaVersion)}`)
            throw new TranslationError('CONFIG_INVALID', 'Stored settings could not be read. Your data has been retained; open settings to recover it.', { reason: 'settings-unreadable' })
        }
    }

    // Only the worker owns writes. Reads and commits share one queue; reading never writes.
    let tail = Promise.resolve()
    const queued = <T>(operation: () => Promise<T>): Promise<T> => {
        const result = tail.then(operation)
        tail = result.then(() => undefined, () => undefined)
        return result
    }
    const read = async (): Promise<Settings> => {
        const items = await area.get(SETTINGS_STORAGE_KEY)
        return parse(items[SETTINGS_STORAGE_KEY])
    }

    return {
        load: () => queued(read),
        save(settings) {
            return queued(async () => {
                const validated = settingsSchema.parse(settings)
                const current = await read()
                if (validated.revision !== current.revision) throw new SettingsConflictError()
                await area.set({ [SETTINGS_STORAGE_KEY]: { ...validated, revision: current.revision + 1 } })
            })
        },
        // Only removes; never reads or writes a default object, so corrupt data can always be cleared.
        reset: () => queued(() => area.remove(SETTINGS_STORAGE_KEY)),
        subscribe(listener) {
            // The previous value only serves change comparison (e.g. site rules); an unreadable one is reported as unknown, not logged.
            const readPrevious = (raw: unknown): Settings | undefined => {
                try {
                    return parseStoredSettings(raw)
                } catch {
                    return undefined
                }
            }
            const callback = (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>) => {
                const change = changes[SETTINGS_STORAGE_KEY]
                if (change) {
                    try {
                        listener(parse(change.newValue), readPrevious(change.oldValue))
                    } catch {
                        // Invalid external writes are surfaced by load; never push secrets/errors to content.
                    }
                }
            }
            area.onChanged.addListener(callback)
            return () => {
                area.onChanged.removeListener(callback)
            }
        },
    }
}

/**
 * Restrict `chrome.storage.local` to trusted contexts so content scripts can
 * never read provider keys directly. Idempotent; safe to call at every start.
 */
export async function ensureTrustedStorageAccess(area: { setAccessLevel: (options: { accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }) => Promise<void> }): Promise<void> {
    await area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
}
