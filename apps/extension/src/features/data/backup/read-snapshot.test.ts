import type { BackupSnapshotPage } from '@limid/contracts/backup-snapshot'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { backupHistory, backupVocabulary, memoryBackupSnapshots } from '../../../test-utils/backup'
import { readSnapshot, type SnapshotProgress } from './read-snapshot'

const token = randomUUID()
const selection = { history: true, vocabulary: false }
const first: BackupSnapshotPage = { token, block: 'history', offset: 0, total: 2, nextOffset: 1, items: [backupHistory(1)] }
const last: BackupSnapshotPage = { token, block: 'history', offset: 1, total: 2, items: [backupHistory(2)] }
function controlled(pages: BackupSnapshotPage[]) {
    return {
        createSnapshot: vi.fn(() => Promise.resolve({ token, counts: { history: 2 } })),
        readSnapshotPage: vi.fn(() => Promise.resolve(pages.shift() ?? last)),
        releaseSnapshot: vi.fn(() => Promise.resolve()),
    }
}
describe('immutable snapshot assembler', () => {
    it('reads all 250 rows, preserves empty selected blocks, and reports only the fixed manifest totals', async () => {
        const source = { history: Array.from({ length: 250 }, (_, index) => backupHistory(index)), vocabulary: [] }
        const client = memoryBackupSnapshots(source)
        const progress = vi.fn<(progress: SnapshotProgress) => void>()
        const rows = await readSnapshot(client, { history: true, vocabulary: true }, undefined, progress)
        expect(rows.history?.map((item) => item.id)).toEqual(source.history.map((item) => item.id))
        expect(rows.vocabulary).toEqual([])
        expect(progress.mock.calls.map(([value]) => value)).toEqual([
            { block: 'history', loaded: 0, total: 250 }, { block: 'history', loaded: 100, total: 250 }, { block: 'history', loaded: 200, total: 250 }, { block: 'history', loaded: 250, total: 250 },
            { block: 'vocabulary', loaded: 0, total: 0 },
        ])
        expect(client.readSnapshotPage).toHaveBeenCalledTimes(3)
        expect(client.releaseSnapshot).toHaveBeenCalledTimes(1)
    })
    it.each([
        { token: randomUUID() }, { block: 'vocabulary', items: [backupVocabulary(1)] }, { offset: 1 }, { total: 3 },
        { items: [] }, { nextOffset: undefined }, { nextOffset: 0 }, { nextOffset: 2 }, { nextOffset: 3 },
        { items: [backupHistory(1), backupHistory(2), backupHistory(3)], nextOffset: undefined },
    ])('fails the entire export on an inconsistent page %j', async (patch) => {
        const client = controlled([{ ...first, ...patch } as BackupSnapshotPage, last])
        await expect(readSnapshot(client, selection)).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
        expect(client.readSnapshotPage).toHaveBeenCalledTimes(1)
        expect(client.releaseSnapshot).toHaveBeenCalledWith(token)
    })
    it.each([{ ...last, items: [backupHistory(1)] }, { ...last, items: [backupHistory(2, { dedupeKey: backupHistory(1).dedupeKey })] }, { ...last, nextOffset: 2 }])('rejects cross-page duplicate identity/key or a nonterminal final page', async (page) => {
        await expect(readSnapshot(controlled([first, page]), selection)).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
    })
    it('requires exactly the selected manifest blocks and keeps a known token for cleanup on selection mismatch', async () => {
        const client = controlled([])
        await expect(readSnapshot(client, { history: true, vocabulary: true })).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
        expect(client.readSnapshotPage).not.toHaveBeenCalled()
        expect(client.releaseSnapshot).toHaveBeenCalledWith(token)
    })
    it('stops after a failed partial page and ignores cleanup failure after a complete result', async () => {
        const client = controlled([first, last])
        client.readSnapshotPage.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('page failed'))
        await expect(readSnapshot(client, selection)).rejects.toThrow('page failed')
        expect(client.readSnapshotPage).toHaveBeenCalledTimes(2)
        expect(client.releaseSnapshot).toHaveBeenCalledTimes(1)
        const complete = controlled([first, last])
        complete.releaseSnapshot.mockRejectedValueOnce(new Error('cleanup failed'))
        expect((await readSnapshot(complete, selection)).history).toHaveLength(2)
    })
    it('cancels after a create or page without progress/completion, but still releases the known token', async () => {
        const controller = new AbortController()
        const client = controlled([first, last])
        client.readSnapshotPage.mockImplementationOnce(() => { controller.abort(); return Promise.resolve(first) })
        const progress = vi.fn()
        await expect(readSnapshot(client, selection, controller.signal, progress)).rejects.toMatchObject({ name: 'AbortError' })
        expect(progress).toHaveBeenCalledTimes(1)
        expect(client.readSnapshotPage).toHaveBeenCalledTimes(1)
        expect(client.releaseSnapshot).toHaveBeenCalledTimes(1)
    })
})
