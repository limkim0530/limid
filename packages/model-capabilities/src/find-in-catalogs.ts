import type { ProviderProtocol, RemoteCatalogSnapshot } from '@limid/contracts'
import { CORRECTIONS } from './corrections'
import { findBestMatch, normalizeModelId } from './match-model'
import type { CapabilitySource, ModelCapabilitiesV1 } from './types'

/** The model catalogs at hand. Either may be missing. */
export interface ModelCatalogs {
    /** Shipped with the extension. */
    packaged?: RemoteCatalogSnapshot | undefined
    /** The user's own download from the settings page. */
    refreshed?: RemoteCatalogSnapshot | undefined
}

/** A dated release or the `latest` alias of a model the catalogs list without it. */
const RELEASE_SUFFIX = /-(?:\d{4}-\d{2}-\d{2}|\d{8}|latest)$/

/**
 * The entry for a model: corrections first, then the catalog fetched last, then the other one. The exact id is tried
 * everywhere before the id without its release suffix. `accept` skips entries that do not answer the question.
 */
export function findInCatalogs(protocol: ProviderProtocol, modelId: string, { packaged, refreshed }: ModelCatalogs, accept: (entry: ModelCapabilitiesV1) => boolean = () => true): { capabilities: ModelCapabilitiesV1; source: CapabilitySource } | undefined {
    const builtin: CapabilitySource = { kind: 'builtin', catalogVersion: packaged?.catalog.catalogVersion }
    const catalogs = [
        ...(packaged ? [{ entries: packaged.catalog.entries, source: builtin }] : []),
        ...(refreshed ? [{ entries: refreshed.catalog.entries, source: { kind: 'remote', catalogVersion: refreshed.catalog.catalogVersion, fetchedAt: refreshed.fetchedAt } as const }] : []),
    ]
    if (packaged && refreshed && Date.parse(refreshed.fetchedAt) >= Date.parse(packaged.fetchedAt)) catalogs.reverse()
    const layers = [{ entries: CORRECTIONS, source: builtin }, ...catalogs]
    const id = normalizeModelId(modelId)
    for (const candidate of new Set([id, id.replace(RELEASE_SUFFIX, '')])) {
        for (const { entries, source } of layers) {
            const capabilities = findBestMatch(entries.filter((entry) => entry.protocol === protocol && accept(entry)), candidate)
            if (capabilities) return { capabilities, source }
        }
    }
    return undefined
}
