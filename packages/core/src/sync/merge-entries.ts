import type { HistoryItemV1, VocabularyItemV1 } from '@limid/contracts'

/**
 * Merging one device's entries with the cloud copy. Each device remembers the versions it last agreed on with the
 * cloud, so a change is recognised by its side, not by comparing two clocks. An entry missing from the cloud is
 * never read as a deletion: only recorded deletions travel.
 */
export interface SyncEntry { id: string; dedupeKey: string; createdAt: number; updatedAt: number }
/** The version both sides had after the last sync. */
export interface SyncedVersion { updatedAt: number; favorite?: boolean }
export type SyncedVersions = ReadonlyMap<string, SyncedVersion>

export interface MergeInput<T extends SyncEntry> {
    local: readonly T[]
    cloud: readonly T[]
    /** Keys other devices deleted, oldest first. */
    cloudDeleted: readonly string[]
    /** Empty before the first sync with this cloud folder: nothing on this device may be deleted then. */
    synced: SyncedVersions
    /** Entries deleted on this device since the last sync, with the version they had. */
    deleted: ReadonlyMap<string, number>
    combine: (local: T, cloud: T, synced: SyncedVersion | undefined) => T
}

export interface MergedEntries<T> {
    entries: Map<string, T>
    /** Entries another device deleted and this one still has unchanged. */
    removed: T[]
    deleted: string[]
}

export function mergeEntries<T extends SyncEntry>({ local, cloud, cloudDeleted, synced, deleted, combine }: MergeInput<T>): MergedEntries<T> {
    const here = new Map(local.map((item) => [item.dedupeKey, item]))
    const entries = new Map<string, T>()
    const gone = new Set(cloudDeleted)
    for (const item of cloud) {
        const key = item.dedupeKey, own = here.get(key), known = synced.get(key)
        if (own) entries.set(key, combine(own, item, known))
        // Deleted here, unless another device has changed it since.
        else if (deleted.has(key) && (item.updatedAt === deleted.get(key) || item.updatedAt === known?.updatedAt)) gone.add(key)
        else entries.set(key, item)
    }
    const removed: T[] = []
    for (const item of local) {
        const key = item.dedupeKey
        if (entries.has(key)) continue
        // Unknown to the last sync means it was added, collected again or restored here afterwards.
        if (gone.has(key) && synced.get(key)?.updatedAt === item.updatedAt) removed.push(item)
        else entries.set(key, item)
    }
    for (const key of entries.keys()) gone.delete(key)
    return { entries, removed, deleted: [...gone] }
}

/** The side that changed since the last sync; if both or neither did, the newer one, and the cloud on a tie. */
function changedSide<T extends SyncEntry>(local: T, cloud: T, synced: SyncedVersion | undefined): T {
    if (local.updatedAt === synced?.updatedAt) return cloud
    if (cloud.updatedAt === synced?.updatedAt) return local
    return local.updatedAt > cloud.updatedAt ? local : cloud
}

export function combineVocabulary(local: VocabularyItemV1, cloud: VocabularyItemV1, synced: SyncedVersion | undefined): VocabularyItemV1 {
    return {
        ...changedSide(local, cloud, synced), id: local.id,
        createdAt: Math.min(local.createdAt, cloud.createdAt), reviewCount: Math.max(local.reviewCount, cloud.reviewCount),
    }
}

export function combineHistory(local: HistoryItemV1, cloud: HistoryItemV1, synced: SyncedVersion | undefined): HistoryItemV1 {
    // Starring does not change `updatedAt`, so the star is compared on its own.
    const favorite = synced?.favorite === undefined ? local.favorite || cloud.favorite
        : local.favorite === synced.favorite ? cloud.favorite : local.favorite
    return { ...changedSide(local, cloud, synced), id: local.id, createdAt: Math.min(local.createdAt, cloud.createdAt), favorite }
}

export interface FittedEntries<T> {
    local: T[]
    cloud: T[]
    /** Entries left out on this device because it is full; history leaves them out silently, like its own cleanup. */
    overflow: number
}

const newestFirst = (left: SyncEntry, right: SyncEntry): number => right.updatedAt - left.updatedAt || (left.dedupeKey < right.dedupeKey ? -1 : 1)

/** Words already on this device always stay; new ones fill the remaining room, newest first. */
export function fitVocabulary(entries: ReadonlyMap<string, VocabularyItemV1>, here: ReadonlySet<string>, limit: number): FittedEntries<VocabularyItemV1> {
    const sorted = [...entries.values()].sort(newestFirst)
    const own = sorted.filter((item) => here.has(item.dedupeKey))
    const added = sorted.filter((item) => !here.has(item.dedupeKey)).slice(0, Math.max(0, limit - own.length))
    return { local: [...own, ...added], cloud: sorted.slice(0, limit), overflow: sorted.length - own.length - added.length }
}

/** Starred entries first, then the newest ordinary ones: this device up to its own retention target, the cloud up to the product limit. */
export function fitHistory(entries: ReadonlyMap<string, HistoryItemV1>, here: ReadonlySet<string>, target: number, limit: number): FittedEntries<HistoryItemV1> {
    const sorted = [...entries.values()].sort(newestFirst)
    const stars = sorted.filter((item) => item.favorite), ordinary = sorted.filter((item) => !item.favorite)
    const own = stars.filter((item) => here.has(item.dedupeKey))
    const kept = [...own, ...stars.filter((item) => !here.has(item.dedupeKey)).slice(0, Math.max(0, limit - own.length))]
    return {
        local: [...kept, ...ordinary.slice(0, Math.max(0, Math.min(target, limit) - kept.length))],
        cloud: [...stars, ...ordinary].slice(0, limit),
        overflow: stars.length - kept.length,
    }
}
