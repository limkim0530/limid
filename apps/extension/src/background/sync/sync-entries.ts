import type { StoredFormat } from '@limid/contracts/stored-formats'
import type { SyncBlockResult } from '@limid/contracts/sync'
import { mergeEntries, type FittedEntries, type MergeInput, type SyncedVersion, type SyncEntry } from '@limid/core/sync'
import { promisify, sha256Hex, type ExclusiveWrites } from '../../platform/chrome/storage/indexeddb-database'
import { readCloudFile, readCloudItems, writeCloudFile } from './cloud-file'
import { contended, readChanged, SYNC_ROUNDS, type SyncContext } from './sync-context'
import type { Schema } from '../on-demand-script'

/** What differs between the vocabulary and the history. */
export interface EntryBlock<T extends SyncEntry> {
    block: 'history' | 'vocabulary'
    limit: number
    /** Entries this device keeps. */
    capacity: number
    schema: Schema<T>
    format: StoredFormat
    /** Derived again from the content; a key in a file is never trusted. */
    key: (item: T) => Promise<string>
    combine: MergeInput<T>['combine']
    fit: (entries: ReadonlyMap<string, T>, here: ReadonlySet<string>) => FittedEntries<T>
    toRow: (item: T) => unknown
    repository: ExclusiveWrites
    notify: () => Promise<void>
}

/** Deletions the cloud file remembers; the oldest go first. */
const MAX_DELETED = 10_000

type SyncedRow = readonly [key: string, updatedAt: number, favorite: boolean | undefined]
type Entry = SyncEntry & { favorite?: boolean; reviewCount?: number }
const versions = (items: readonly Entry[]): SyncedRow[] => items.map((item) => [item.dedupeKey, item.updatedAt, item.favorite])
const readVersions = (synced: unknown): Map<string, SyncedVersion> => new Map(((synced ?? []) as SyncedRow[])
    .map(([key, updatedAt, favorite]) => [key, { updatedAt, ...(favorite === undefined ? {} : { favorite }) }]))
/** Changes with everything `same` compares, and when more entries fit. */
const fingerprint = (capacity: number, items: readonly Entry[]): Promise<string> => sha256Hex(JSON.stringify([capacity, items
    .map((item) => JSON.stringify([item.dedupeKey, item.updatedAt, item.createdAt, item.favorite, item.reviewCount])).sort()]))
/** Ids differ between devices and say nothing about the content. */
const same = (left: Entry, right: Entry): boolean => left.updatedAt === right.updatedAt && left.createdAt === right.createdAt
    && left.favorite === right.favorite && left.reviewCount === right.reviewCount

export async function syncEntries<T extends Entry>(entries: EntryBlock<T>, context: SyncContext): Promise<SyncBlockResult> {
    const { folder, state, exclusive, header } = context
    const { block, limit, capacity } = entries, name = `${block}.json`
    const total = { status: 'done' as const, added: 0, updated: 0, removed: 0, uploaded: 0, overflow: 0 }
    const start = await readChanged(context, block, async () =>
        fingerprint(capacity, (await entries.repository.exclusive(async (store) => ({ rows: await promisify(store.getAll() as IDBRequest<T[]>), changed: false }))).rows))
    if ('seen' in start) return { ...total, overflow: start.seen.overflow }
    let { file } = start
    for (let round = 0; round < SYNC_ROUNDS; round++) {
        const content = readCloudFile(file?.text, block)
        const cloud = await Promise.all((content ? readCloudItems(content.content, entries.schema, entries.format, limit) : []).map(async (item) => ({ ...item, dedupeKey: await entries.key(item) })))
        const cloudDeleted = content?.deleted ?? []

        const merged = await exclusive(async () => {
            const { synced, deleted, deletionIds } = await state.read(block)
            const result = await entries.repository.exclusive(async (store) => {
                const local = (await promisify<unknown[]>(store.getAll())).map((row) => {
                    const parsed = entries.schema.safeParse(row)
                    if (!parsed.success) throw new Error('A stored entry is not readable')
                    return parsed.data
                })
                const here = new Map(local.map((item) => [item.dedupeKey, item]))
                const merge = mergeEntries({ local, cloud, cloudDeleted, synced: readVersions(synced), deleted, combine: entries.combine })
                const fitted = entries.fit(merge.entries, new Set(here.keys()))
                const kept = new Set(fitted.local.map((item) => item.dedupeKey)), ids = new Set<string>()
                let added = 0, updated = 0, dropped = 0
                for (const item of local) {
                    if (kept.has(item.dedupeKey)) { ids.add(item.id); continue }
                    store.delete(item.id)
                    dropped += 1
                }
                for (const item of fitted.local) {
                    const own = here.get(item.dedupeKey)
                    if (own && same(own, item)) continue
                    // Another entry of this device may already have the id.
                    const id = own?.id ?? (ids.has(item.id) ? crypto.randomUUID() : item.id)
                    ids.add(id)
                    store.put(entries.toRow({ ...item, id }))
                    if (own) updated += 1
                    else added += 1
                }
                return { added, updated, removed: merge.removed.length, overflow: fitted.overflow, local: fitted.local, cloud: fitted.cloud, deleted: merge.deleted.slice(-MAX_DELETED), changed: added + updated + dropped > 0 }
            })
            // This device now contains the cloud copy, so from here on only what differs from it is a change, even if the upload fails.
            await state.save(block, versions(cloud))
            return { ...result, deletionIds }
        })
        if (merged.changed) await entries.notify().catch(() => undefined)
        total.added += merged.added
        total.updated += merged.updated
        total.removed += merged.removed
        total.overflow = merged.overflow

        const complete = async (etag: string | undefined) => ({
            deletionIds: merged.deletionIds, seen: etag === undefined ? undefined : { etag, here: await fingerprint(capacity, merged.local), overflow: merged.overflow },
        })
        const before = new Map(cloud.map((item) => [item.dedupeKey, item])), known = new Set(cloudDeleted)
        const sent = merged.cloud.filter((item) => { const old = before.get(item.dedupeKey); return !old || !same(old, item) }).length
        const deletions = merged.deleted.filter((key) => !known.has(key))
        if (sent === 0 && deletions.length === 0 && merged.deleted.length === known.size) {
            await state.save(block, versions(cloud), await complete(file?.etag))
            return total
        }
        const written = await folder.write(name, writeCloudFile(block, merged.cloud, header(), { deleted: merged.deleted }), file)
        if (written.written) {
            await state.save(block, versions(merged.cloud), await complete(written.etag))
            return { ...total, uploaded: sent + deletions.length }
        }
        file = written.current
    }
    throw contended()
}
