import type { HistoryItemV1, VocabularyItemV1 } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { combineHistory, combineVocabulary, fitHistory, fitVocabulary, mergeEntries, type SyncedVersion, type SyncedVersions } from './merge-entries'

const word = (key: string, updatedAt: number, overrides: Partial<VocabularyItemV1> = {}): VocabularyItemV1 => ({
    schemaVersion: 1, id: `id-${key}`, dedupeKey: key, term: key, description: `${key}@${updatedAt}`, sourceLanguage: 'en', targetLanguage: 'zh-Hans',
    createdAt: 1, updatedAt, reviewCount: 0, ...overrides,
})
const record = (key: string, updatedAt: number, overrides: Partial<HistoryItemV1> = {}): HistoryItemV1 => ({
    schemaVersion: 1, id: `id-${key}`, dedupeKey: key, createdAt: 1, updatedAt, text: key, result: `${key}@${updatedAt}`, sourceLanguage: 'auto', targetLanguage: 'zh-Hans',
    actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'P', modelId: 'm', surface: 'workbench', outputRenderingFormat: 'inherit', favorite: false, ...overrides,
})
const versions = (entries: Record<string, number>): SyncedVersions => new Map(Object.entries(entries).map(([key, updatedAt]) => [key, { updatedAt }]))
const deletions = (entries: Record<string, number>): ReadonlyMap<string, number> => new Map(Object.entries(entries))

interface Sides { local?: VocabularyItemV1[]; cloud?: VocabularyItemV1[]; cloudDeleted?: string[]; synced?: SyncedVersions; deleted?: ReadonlyMap<string, number> }
const merge = ({ local = [], cloud = [], cloudDeleted = [], synced = new Map(), deleted = new Map() }: Sides) =>
    mergeEntries({ local, cloud, cloudDeleted, synced, deleted, combine: combineVocabulary })

describe('mergeEntries', () => {
    it('adds what only one side has', () => {
        const merged = merge({ local: [word('a', 1)], cloud: [word('b', 2)] })
        expect([...merged.entries.keys()].sort()).toEqual(['a', 'b'])
        expect(merged).toMatchObject({ removed: [], deleted: [] })
    })

    it('passes a deletion on when the cloud still has the version deleted here', () => {
        expect(merge({ cloud: [word('a', 5)], synced: versions({ a: 5 }), deleted: deletions({ a: 5 }) })).toEqual({ entries: new Map(), removed: [], deleted: ['a'] })
        // Changed here after the last sync, then deleted: the cloud still has the synced version.
        expect(merge({ cloud: [word('a', 5)], synced: versions({ a: 5 }), deleted: deletions({ a: 8 }) }).deleted).toEqual(['a'])
    })

    it('keeps an entry another device changed after this one deleted it', () => {
        const merged = merge({ cloud: [word('a', 9)], synced: versions({ a: 5 }), deleted: deletions({ a: 5 }) })
        expect(merged.entries.get('a')?.updatedAt).toBe(9)
        expect(merged.deleted).toEqual([])
    })

    it('removes an unchanged entry another device deleted', () => {
        const item = word('a', 5)
        expect(merge({ local: [item], cloudDeleted: ['a'], synced: versions({ a: 5 }) })).toEqual({ entries: new Map(), removed: [item], deleted: ['a'] })
    })

    it.each([
        ['changed here since', word('a', 6), versions({ a: 5 })],
        ['collected again or restored from a file here', word('a', 6), versions({})],
    ])('keeps an entry another device deleted when it was %s, and withdraws the deletion', (_case, item, synced) => {
        const merged = merge({ local: [item], cloudDeleted: ['a'], synced })
        expect(merged.entries.get('a')).toEqual(item)
        expect(merged).toMatchObject({ removed: [], deleted: [] })
    })

    it('does not read a missing entry as a deletion', () => {
        const merged = merge({ local: [word('a', 5)], cloud: [], synced: versions({ a: 5 }) })
        expect([...merged.entries.keys()]).toEqual(['a'])
        expect(merged.removed).toEqual([])
    })

    it('deletes nothing on this device the first time it connects', () => {
        const merged = merge({ local: [word('a', 5), word('b', 5)], cloudDeleted: ['a', 'b', 'c'] })
        expect(merged.removed).toEqual([])
        expect([...merged.entries.keys()]).toEqual(['a', 'b'])
        expect(merged.deleted).toEqual(['c'])
    })

    it('collects a word again after deleting it', () => {
        const merged = merge({ local: [word('a', 9)], cloud: [word('a', 5)], synced: versions({ a: 5 }), deleted: deletions({ a: 5 }) })
        expect(merged.entries.get('a')?.updatedAt).toBe(9)
        expect(merged.deleted).toEqual([])
    })

    it('keeps the deletions of other devices in order', () => {
        expect(merge({ cloud: [word('c', 1)], cloudDeleted: ['x', 'y'], deleted: deletions({ c: 1 }) }).deleted).toEqual(['x', 'y', 'c'])
    })
})

describe('combineVocabulary', () => {
    const synced: SyncedVersion = { updatedAt: 5 }
    it('takes the changed side without comparing clocks', () => {
        // The clock of this device is behind: its change carries an older time than the synced version.
        expect(combineVocabulary(word('a', 3), word('a', 5), synced).description).toBe('a@3')
        expect(combineVocabulary(word('a', 5), word('a', 3), synced).description).toBe('a@3')
    })
    it('takes the newer version when both changed or nothing is known, and the cloud on a tie', () => {
        expect(combineVocabulary(word('a', 8), word('a', 7), synced).description).toBe('a@8')
        expect(combineVocabulary(word('a', 6), word('a', 7), undefined).description).toBe('a@7')
        expect(combineVocabulary(word('a', 7, { description: 'local' }), word('a', 7, { description: 'cloud' }), undefined).description).toBe('cloud')
    })
    it('keeps the local id, the earliest creation time and the highest review count', () => {
        expect(combineVocabulary(word('a', 8, { id: 'here', createdAt: 4, reviewCount: 2 }), word('a', 9, { id: 'there', createdAt: 3, reviewCount: 6 }), synced))
            .toMatchObject({ id: 'here', createdAt: 3, reviewCount: 6, updatedAt: 9 })
    })
})

describe('combineHistory', () => {
    const star = (local: boolean, cloud: boolean, synced?: boolean): boolean =>
        combineHistory(record('a', 5, { favorite: local }), record('a', 5, { favorite: cloud }), synced === undefined ? undefined : { updatedAt: 5, favorite: synced }).favorite
    it('passes starring and unstarring on, and unites the stars when nothing is known', () => {
        expect([star(true, false, false), star(false, true, false)]).toEqual([true, true])
        expect([star(false, true, true), star(true, false, true)]).toEqual([false, false])
        expect([star(true, false), star(false, true), star(false, false)]).toEqual([true, true, false])
    })
    it('takes the result and the star from different sides', () => {
        const merged = combineHistory(record('a', 5, { favorite: true }), record('a', 9), { updatedAt: 5, favorite: false })
        expect(merged).toMatchObject({ result: 'a@9', favorite: true })
    })
})

describe('capacity', () => {
    const map = <T extends { dedupeKey: string }>(...items: T[]): Map<string, T> => new Map(items.map((item) => [item.dedupeKey, item]))
    const keys = (items: readonly { dedupeKey: string }[]): string[] => items.map((item) => item.dedupeKey)

    it('never drops a word of this device for a newer one', () => {
        const fitted = fitVocabulary(map(word('old', 1), word('new', 9), word('newer', 10), word('newest', 11)), new Set(['old', 'new']), 3)
        expect(keys(fitted.local)).toEqual(['new', 'old', 'newest'])
        expect(keys(fitted.cloud)).toEqual(['newest', 'newer', 'new'])
        expect(fitted.overflow).toBe(1)
    })

    it('keeps starred entries first and the newest ordinary ones within the target of this device', () => {
        const fitted = fitHistory(map(record('s', 1, { favorite: true }), record('a', 2), record('b', 3), record('c', 4)), new Set(['a']), 2, 3)
        expect(keys(fitted.local)).toEqual(['s', 'c'])
        expect(keys(fitted.cloud)).toEqual(['s', 'c', 'b'])
        expect(fitted.overflow).toBe(0)
    })

    it('keeps every starred entry of this device and counts the ones that do not fit', () => {
        const stars = ['a', 'b', 'c', 'd'].map((key, index) => record(key, index, { favorite: true }))
        const fitted = fitHistory(map(...stars), new Set(['a', 'b']), 1, 3)
        expect(keys(fitted.local)).toEqual(['b', 'a', 'd'])
        expect(keys(fitted.cloud)).toEqual(['d', 'c', 'b'])
        expect(fitted.overflow).toBe(1)
    })
})

describe('two devices', () => {
    /** One device with the state it keeps between syncs; `sync` is the whole exchange with the shared cloud copy. */
    class Device {
        items = new Map<string, HistoryItemV1>()
        synced: SyncedVersions = new Map()
        deleted = new Map<string, number>()
        put(item: HistoryItemV1): void { this.items.set(item.dedupeKey, item) }
        remove(key: string): void { const item = this.items.get(key); if (item) { this.items.delete(key); this.deleted.set(key, item.updatedAt) } }
        sync(cloud: { items: HistoryItemV1[]; deleted: string[] }): void {
            const merged = mergeEntries({ local: [...this.items.values()], cloud: cloud.items, cloudDeleted: cloud.deleted, synced: this.synced, deleted: this.deleted, combine: combineHistory })
            this.items = new Map(merged.entries)
            cloud.items = [...merged.entries.values()]
            cloud.deleted = merged.deleted
            this.synced = new Map(cloud.items.map((item) => [item.dedupeKey, { updatedAt: item.updatedAt, favorite: item.favorite }]))
            this.deleted.clear()
        }
        view(): string[] { return [...this.items.values()].map((item) => `${item.dedupeKey}@${item.updatedAt}${item.favorite ? '*' : ''}`).sort() }
    }

    it('end up the same after any mix of changes, whichever syncs first', () => {
        // A small deterministic generator: failures can be repeated from the printed seed.
        for (let seed = 1; seed <= 300; seed++) {
            let state = seed
            const random = (below: number): number => { state = (state * 48271) % 2147483647; return state % below }
            const cloud = { items: [] as HistoryItemV1[], deleted: [] as string[] }
            const devices = [new Device(), new Device(), new Device()]
            for (let step = 1; step <= 40; step++) {
                const device = devices[random(devices.length)]!, key = 'abcd'[random(4)]!, own = device.items.get(key)
                const action = random(5)
                if (action === 0) device.put(record(key, step, { favorite: own?.favorite ?? false }))
                else if (action === 1) device.remove(key)
                else if (action === 2 && own) device.put({ ...own, favorite: !own.favorite })
                else device.sync(cloud)
            }
            for (let round = 0; round < 2; round++) for (const device of devices) device.sync(cloud)
            const views = devices.map((device) => device.view())
            expect(views[1], `seed ${seed}`).toEqual(views[0])
            expect(views[2], `seed ${seed}`).toEqual(views[0])
            // Nothing is both present and deleted.
            expect(cloud.items.filter((item) => cloud.deleted.includes(item.dedupeKey)), `seed ${seed}`).toEqual([])
        }
    })

    it('do not bring back a deleted entry through a device that was away', () => {
        const cloud = { items: [] as HistoryItemV1[], deleted: [] as string[] }, a = new Device(), b = new Device()
        a.put(record('x', 1)); a.sync(cloud); b.sync(cloud)
        a.remove('x'); a.sync(cloud); a.sync(cloud)
        expect(b.view()).toEqual(['x@1'])
        b.sync(cloud); a.sync(cloud)
        expect([a.view(), b.view()]).toEqual([[], []])
    })
})
