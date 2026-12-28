import { MAX_BACKUP_SNAPSHOT_PAGE_BYTES } from '@limid/contracts/backup-snapshot'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backupHistory } from '../test-utils/backup'
import type { BackupSnapshotRows, SnapshotRow } from '../platform/chrome/storage/indexeddb-backup-snapshot-reader'
import { createBackupSnapshotStore } from './backup-snapshot-store'
import { BACKUP_PARTS } from './load-backup-runtime'

const selection = { history: true, vocabulary: false }
function row(index: number, extra: Parameters<typeof backupHistory>[1] = {}): SnapshotRow {
    const item = backupHistory(index, { favorite: false, ...extra })
    const json = JSON.stringify(item)
    return { id: item.id, updatedAt: item.updatedAt, json, byteLength: new TextEncoder().encode(json).byteLength }
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
describe('single bounded Worker backup session', () => {
    it('reserves while building, releases a timed-out capture, and ignores its late result without clearing a newer session', async () => {
        let clock = 0
        let finish!: (rows: BackupSnapshotRows) => void
        const capture = vi.fn().mockImplementationOnce(() => new Promise<BackupSnapshotRows>((resolve) => { finish = resolve }))
            .mockResolvedValue({ history: [row(2)] })
        const store = createBackupSnapshotStore({ capture }, { parts: BACKUP_PARTS, now: () => clock, createToken: randomUUID })
        const pending = store.create('a', selection)
        const failed = expect(pending).rejects.toMatchObject({ reason: 'backup-export-failed' })
        await expect(store.create('b', selection)).rejects.toMatchObject({ reason: 'backup-export-busy' })
        clock = 30_000
        vi.advanceTimersByTime(30_000)
        await failed
        const second = await store.create('b', selection)
        finish({ history: [row(1)] })
        await Promise.resolve()
        expect(store.page('b', second.token, 'history', 0).items[0]?.id).toBe('h2')
        store.release('b', second.token)
    })
    it('releases failed captures and copies immutable cache rows, producing repeatable fresh page objects', async () => {
        const rows = [row(1)]
        const capture = vi.fn().mockRejectedValueOnce(new Error('open failed')).mockResolvedValue({ history: rows })
        const store = createBackupSnapshotStore({ capture }, { parts: BACKUP_PARTS, createToken: randomUUID })
        await expect(store.create('a', selection)).rejects.toThrow('open failed')
        const manifest = await store.create('a', selection)
        rows[0] = row(2)
        const first = store.page('a', manifest.token, 'history', 0)
        first.items[0]!.id = 'edited-page'
        expect(store.page('a', manifest.token, 'history', 0).items[0]?.id).toBe('h1')
        expect(store.page('a', manifest.token, 'history', 1)).toMatchObject({ offset: 1, total: 1, items: [] })
        store.release('a', manifest.token)
        store.release('a', manifest.token)
        expect(() => store.page('a', manifest.token, 'history', 0)).toThrow()
    })
    it('binds read/release to the document and does not let errors extend a lease', async () => {
        let clock = 0
        const store = createBackupSnapshotStore({ capture: () => Promise.resolve({ history: [] }) }, { parts: BACKUP_PARTS, now: () => clock, createToken: randomUUID })
        const manifest = await store.create('a', selection)
        store.release('b', manifest.token)
        expect(() => store.page('b', manifest.token, 'history', 0)).toThrow(expect.objectContaining({ reason: 'backup-export-expired' }))
        clock = 59_999
        expect(() => store.page('a', manifest.token, 'vocabulary', 0)).toThrow(expect.objectContaining({ reason: 'backup-export-invalid' }))
        clock = 60_000
        expect(() => store.page('a', manifest.token, 'history', 0)).toThrow(expect.objectContaining({ reason: 'backup-export-expired' }))
        const next = await store.create('b', selection)
        expect(store.page('b', next.token, 'history', 0).items).toEqual([])
        store.release('b', next.token)
    })
    it('refreshes idle time for valid pages, but enforces five minutes regardless of page activity or wall-clock rollback', async () => {
        let clock = 0
        const store = createBackupSnapshotStore({ capture: () => Promise.resolve({ history: [] }) }, { parts: BACKUP_PARTS, now: () => clock, createToken: randomUUID })
        const manifest = await store.create('a', selection)
        for (clock = 50_000; clock < 300_000; clock += 50_000) {
            vi.setSystemTime(new Date(0))
            expect(store.page('a', manifest.token, 'history', 0).items).toEqual([])
        }
        expect(() => store.page('a', manifest.token, 'history', 0)).toThrow(expect.objectContaining({ reason: 'backup-export-expired' }))
    })
    it('caps pages at 100, retains empty selected blocks, and fits the largest legal escaped row in 4 MiB', async () => {
        const rows = Array.from({ length: 101 }, (_, index) => row(index))
        const store = createBackupSnapshotStore({ capture: () => Promise.resolve({ history: rows, vocabulary: [] }) }, { parts: BACKUP_PARTS, createToken: randomUUID })
        const manifest = await store.create('a', { history: true, vocabulary: true })
        expect(manifest.counts).toEqual({ history: 101, vocabulary: 0 })
        const first = store.page('a', manifest.token, 'history', 0)
        expect(first.items).toHaveLength(100)
        expect(first.nextOffset).toBe(100)
        expect(store.page('a', manifest.token, 'history', 100).items).toHaveLength(1)
        expect(store.page('a', manifest.token, 'vocabulary', 0).items).toEqual([])
        store.release('a', manifest.token)
        const escaped = [row(1, { text: `${'\0'.repeat(19_999)}1`, result: '\0'.repeat(400_000) }), row(2, { text: `${'\0'.repeat(19_999)}2`, result: '\0'.repeat(400_000) })]
        const large = createBackupSnapshotStore({ capture: () => Promise.resolve({ history: escaped }) }, { parts: BACKUP_PARTS, createToken: randomUUID })
        const big = await large.create('a', selection)
        const page = large.page('a', big.token, 'history', 0)
        expect(page.items).toHaveLength(1)
        expect(page.nextOffset).toBe(1)
        expect(new TextEncoder().encode(JSON.stringify({ version: 1, type: 'backup.snapshot.page', payload: page })).byteLength).toBeLessThanOrEqual(MAX_BACKUP_SNAPSHOT_PAGE_BYTES)
        expect(large.page('a', big.token, 'history', 1).items).toHaveLength(1)
        large.release('a', big.token)
    })
    it('counts every wrapper byte at the production 4 MiB boundary, splitting when just one more byte would overflow', async () => {
        const token = randomUUID()
        const items = Array.from({ length: 11 }, (_, index) => backupHistory(index, { result: '', favorite: false }))
        const wire = { version: 1, type: 'backup.snapshot.page', payload: { token, block: 'history', offset: 0, total: 11, items } }
        let remaining = MAX_BACKUP_SNAPSHOT_PAGE_BYTES - new TextEncoder().encode(JSON.stringify(wire)).byteLength
        for (const item of items) { const length = Math.min(400_000, remaining); item.result = 'a'.repeat(length); remaining -= length }
        expect(remaining).toBe(0)
        const rows = items.map((item) => { const json = JSON.stringify(item); return { id: item.id, updatedAt: item.updatedAt, json, byteLength: new TextEncoder().encode(json).byteLength } })
        const store = createBackupSnapshotStore({ capture: () => Promise.resolve({ history: rows }) }, { parts: BACKUP_PARTS, createToken: () => token })
        await store.create('a', selection)
        const exact = store.page('a', token, 'history', 0)
        expect(exact.items).toHaveLength(11)
        expect(new TextEncoder().encode(JSON.stringify({ version: 1, type: 'backup.snapshot.page', payload: exact })).byteLength).toBe(MAX_BACKUP_SNAPSHOT_PAGE_BYTES)
        store.release('a', token)
        items[10]!.result += 'a'
        const json = JSON.stringify(items[10])
        rows[10] = { ...rows[10]!, json, byteLength: new TextEncoder().encode(json).byteLength }
        await store.create('a', selection)
        expect(store.page('a', token, 'history', 0)).toMatchObject({ nextOffset: 10 })
        store.release('a', token)
    })
})
