import type { ModelCapabilityOverride, ProviderProtocol } from '@limid/contracts'
import { findInCatalogs, type ModelCatalogs } from './find-in-catalogs'
import type { ResolvedCapabilities } from './types'
import { unknownModelCapabilities } from './unknown-model'

export interface ResolveCapabilitiesInput {
    protocol: ProviderProtocol
    modelId: string
    /** The model's own profile from settings; wins over every catalog layer. */
    override?: ModelCapabilityOverride | undefined
    catalogs: ModelCatalogs
}

/**
 * Resolution order (first match wins): the model's own override > corrections > the newer catalog > the older one >
 * unknown.
 *
 * Layers replace each other as whole profiles. Field-level merging across
 * layers is deliberately not done: a partially merged profile could combine one
 * catalog's effort ladder with another's parameter style that never emitted it.
 * If nothing matches, the conservative unknown-model profile is returned.
 */
export function resolveCapabilities({ protocol, modelId, override, catalogs }: ResolveCapabilitiesInput): ResolvedCapabilities {
    const named = modelId.trim().length > 0
    if (named && override) {
        return {
            capabilities: { schemaVersion: 1, modelPattern: '*', protocol, ...override },
            source: { kind: 'user-override' },
            isUnknownModel: false,
        }
    }
    const found = named ? findInCatalogs(protocol, modelId, catalogs) : undefined
    if (found) return { ...found, isUnknownModel: false }
    return { capabilities: unknownModelCapabilities(protocol), source: { kind: 'unknown-model' }, isUnknownModel: true }
}
