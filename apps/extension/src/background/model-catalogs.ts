import type { RemoteCatalogSnapshot } from '@limid/contracts'
import type { ModelCatalogs } from '@limid/model-capabilities'

export type LoadModelCatalogs = () => Promise<ModelCatalogs>

/** Both model catalogs for one request or save. A packaged one that cannot be read is left out and reported. */
export function createModelCatalogs(refreshed: () => Promise<RemoteCatalogSnapshot | undefined>, packaged: () => Promise<RemoteCatalogSnapshot>, onUnreadable: (error: unknown) => void): LoadModelCatalogs {
    return async () => {
        const [own, shipped] = await Promise.all([refreshed(), packaged().catch((error: unknown) => { onUnreadable(error); return undefined })])
        return { packaged: shipped, refreshed: own }
    }
}
