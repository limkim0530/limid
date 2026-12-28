import { managementResponseSchema, type ManagementRequest, type RemoteCatalogSnapshot } from '@limid/contracts'
import { invalidResponse, RequestError } from './request-error'

/**
 * Options-page client for the remote capability catalog cache. The page downloads and maps models.dev
 * itself; the worker only validates and owns the `storage.local` write.
 */
export interface CatalogClient {
    load(): Promise<RemoteCatalogSnapshot | undefined>
    save(snapshot: RemoteCatalogSnapshot): Promise<RemoteCatalogSnapshot | undefined>
    clear(): Promise<RemoteCatalogSnapshot | undefined>
}

export function createCatalogClient(send: (request: ManagementRequest) => Promise<unknown>): CatalogClient {
    const call = async (request: ManagementRequest): Promise<RemoteCatalogSnapshot | undefined> => {
        const parsed = managementResponseSchema.safeParse(await send(request))
        if (!parsed.success) throw invalidResponse('The catalog service returned an invalid response.')
        const response = parsed.data
        if (response.type === 'error') throw new RequestError(response.payload.error)
        if (response.type !== 'management.catalog') throw invalidResponse('The catalog service returned an unexpected response.')
        return response.payload
    }
    return {
        load: () => call({ version: 1, type: 'management.catalog.get' }),
        save: (snapshot) => call({ version: 1, type: 'management.catalog.save', payload: snapshot }),
        clear: () => call({ version: 1, type: 'management.catalog.clear' }),
    }
}
