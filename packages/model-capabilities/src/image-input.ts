import type { ProviderProtocol } from '@limid/contracts'
import { findInCatalogs, type ModelCatalogs } from './find-in-catalogs'

/**
 * Whether a model reads pictures; undefined when no catalog says.
 *
 * This only drives a hint. The user's own capability profile is not read, it only covers request parameters.
 */
export function supportsImageInput(protocol: ProviderProtocol, modelId: string, catalogs: ModelCatalogs): boolean | undefined {
    return findInCatalogs(protocol, modelId, catalogs, (entry) => entry.imageInput !== undefined)?.capabilities.imageInput
}
