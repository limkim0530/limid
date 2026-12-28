import { CAPABILITY_CATALOG_STORAGE_KEY, remoteCatalogSnapshotSchema, type RemoteCatalogSnapshot } from '@limid/contracts'
import type { StorageAreaLike } from './chrome-settings-repository'

/**
 * Cached remote capability catalog. Lives in `storage.local` next to
 * `settings`; only the worker writes it. The Options page downloads and maps
 * models.dev and hands the result over a management message; the worker
 * validates it here before persisting.
 *
 * The catalog is a regenerable cache: a corrupt value reads as "not stored"
 * (logged, never thrown) so a bad write can never break translation.
 */
export interface CatalogRepository {
    load(): Promise<RemoteCatalogSnapshot | undefined>
    save(snapshot: RemoteCatalogSnapshot): Promise<void>
    clear(): Promise<void>
}

export interface ChromeCatalogRepositoryOptions {
    /** Called when the stored value fails validation; receives only schema issue paths. */
    onInvalid?: (issues: string[]) => void
}

type CatalogStorageArea = Pick<StorageAreaLike, 'get' | 'set' | 'remove'>

export function createChromeCatalogRepository(area: CatalogStorageArea, options: ChromeCatalogRepositoryOptions = {}): CatalogRepository {
    return {
        async load() {
            const items = await area.get(CAPABILITY_CATALOG_STORAGE_KEY)
            const raw = items[CAPABILITY_CATALOG_STORAGE_KEY]
            if (raw === undefined) return undefined
            const parsed = remoteCatalogSnapshotSchema.safeParse(raw)
            if (parsed.success) return parsed.data
            options.onInvalid?.(parsed.error.issues.slice(0, 3).map((issue) => issue.path.join('.') || '<root>'))
            return undefined
        },
        async save(snapshot) {
            await area.set({ [CAPABILITY_CATALOG_STORAGE_KEY]: remoteCatalogSnapshotSchema.parse(snapshot) })
        },
        clear: () => area.remove(CAPABILITY_CATALOG_STORAGE_KEY),
    }
}
