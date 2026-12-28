import { remoteCatalogSnapshotSchema, type ModelCapabilitiesV1, type RemoteCatalogSnapshot } from '@limid/contracts'
import { CORRECTIONS } from '../corrections'
import { matchesModelPattern } from '../match-model'

/** Models are named `protocol model-id`, because one model may be listed for several protocols. */
export interface CatalogMergeReport {
    added: string[]
    updated: string[]
    /** Gone from models.dev but kept, because compatible services may still offer them. */
    kept: string[]
    /** What models.dev now says about the corrected models. */
    corrections: { name: string; upstream: 'missing' | 'same' | 'different' }[]
}

const nameOf = (entry: ModelCapabilitiesV1): string => `${entry.protocol} ${entry.modelPattern.toLowerCase()}`
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0
/** Key order does not count as a difference. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => compare(a, b))) : item)

/**
 * Merges a fresh models.dev mapping into the packaged catalog: new and changed entries are taken
 * over, nothing is ever removed. `catalog` is the old object itself when no entry changed.
 */
export function mergeCatalog(previous: RemoteCatalogSnapshot | undefined, next: RemoteCatalogSnapshot): { catalog: RemoteCatalogSnapshot; report: CatalogMergeReport } {
    if (previous && Date.parse(next.fetchedAt) < Date.parse(previous.fetchedAt)) throw new Error(`The new data (${next.fetchedAt}) is older than the packaged catalog (${previous.fetchedAt}).`)
    const before = new Map(previous?.catalog.entries.map((entry) => [nameOf(entry), entry]))
    const incoming = new Map(next.catalog.entries.map((entry) => [nameOf(entry), entry]))
    const report: CatalogMergeReport = {
        added: [...incoming.keys()].filter((name) => !before.has(name)).sort(compare),
        updated: [...incoming].filter(([name, entry]) => before.has(name) && canonical(before.get(name)) !== canonical(entry)).map(([name]) => name).sort(compare),
        kept: [...before.keys()].filter((name) => !incoming.has(name)).sort(compare),
        corrections: CORRECTIONS.map((correction) => {
            const upstream = next.catalog.entries.filter((entry) => entry.protocol === correction.protocol && matchesModelPattern(correction.modelPattern, entry.modelPattern))
            const same = upstream.every((entry) => canonical({ ...entry, modelPattern: '' }) === canonical({ ...correction, modelPattern: '' }))
            return { name: nameOf(correction), upstream: upstream.length === 0 ? 'missing' : same ? 'same' : 'different' }
        }),
    }
    if (previous && report.added.length + report.updated.length === 0) return { catalog: previous, report }
    const { etag: _etag, ...rest } = next
    const entries = [...new Map([...before, ...incoming])].sort(([a], [b]) => compare(a, b)).map(([, entry]) => entry)
    return { catalog: remoteCatalogSnapshotSchema.parse({ ...rest, catalog: { ...next.catalog, entries } }), report }
}

/** One model per line, its name first, so a sync reads well as a diff. */
export function formatCatalog({ catalog: { entries, ...catalog }, ...snapshot }: RemoteCatalogSnapshot): string {
    const head = JSON.stringify({ ...snapshot, catalog: { ...catalog, entries: [] } })
    return `${head.slice(0, head.lastIndexOf('[]'))}[\n${entries.map(({ modelPattern, protocol, ...entry }) => JSON.stringify({ modelPattern, protocol, ...entry })).join(',\n')}\n]}}\n`
}
