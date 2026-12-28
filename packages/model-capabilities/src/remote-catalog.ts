import { remoteCapabilityCatalogV1Schema, type RemoteCapabilityCatalogV1 } from '@limid/contracts'

/**
 * The catalog schema and the stored snapshot type live in `@limid/contracts` so
 * the management messages can carry them. The models.dev mapper that produces a
 * catalog is in `./remote/models-dev`; the download and storage adapters live
 * in the extension.
 */
export { remoteCapabilityCatalogV1Schema } from '@limid/contracts'
export type { RemoteCapabilityCatalogV1, RemoteCatalogSnapshot } from '@limid/contracts'

export type ParseRemoteCatalogResult =
    | { ok: true; catalog: RemoteCapabilityCatalogV1 }
    | { ok: false; issues: string[] }

export function parseRemoteCatalog(input: unknown): ParseRemoteCatalogResult {
    const result = remoteCapabilityCatalogV1Schema.safeParse(input)
    if (result.success) {
        return { ok: true, catalog: result.data }
    }
    return {
        ok: false,
        issues: result.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    }
}
