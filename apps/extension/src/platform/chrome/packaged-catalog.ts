import { remoteCatalogSnapshotSchema, type RemoteCatalogSnapshot } from '@limid/contracts'

/**
 * Reads the model catalog shipped in the package. `wxt.config.ts` copies it from
 * `@limid/model-capabilities`. It is kept once read; after a failure the next call reads it again.
 */
export function createPackagedCatalog(read: () => Promise<Response> = () => fetch(chrome.runtime.getURL('/model-catalog.json'))): () => Promise<RemoteCatalogSnapshot> {
    let loading: Promise<RemoteCatalogSnapshot> | undefined
    const load = async (): Promise<RemoteCatalogSnapshot> => {
        try {
            return remoteCatalogSnapshotSchema.parse(await (await read()).json())
        } catch (error) {
            loading = undefined
            throw error
        }
    }
    return () => loading ??= load()
}
