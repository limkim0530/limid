import { backupExportError, BACKUP_SNAPSHOT_MESSAGE_TIMEOUT_MS } from '@limid/contracts/backup-snapshot'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupHistory } from '../../../test-utils/backup'
import { createBackupClient } from './backup-client'

const token = randomUUID()
const manifest = { version: 1, type: 'backup.snapshot.created', payload: { token, counts: { history: 0 } } }
const page = { version: 1, type: 'backup.snapshot.page', payload: { token, block: 'history', offset: 0, total: 0, items: [] } }
const ok = { version: 1, type: 'ok' }
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
describe('Options backup client', () => {
    it.each(['added', 'updated', 'skipped', 'overflow', 'pruned'])('rejects an import reply missing %s rather than supplying zero', async (field) => {
        const payload = { added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 }
        Reflect.deleteProperty(payload, field)
        await expect(createBackupClient(() => Promise.resolve({ version: 1, type: 'history.imported', payload })).importHistory([backupHistory(1)])).rejects.toThrow()
    })
    it('uses independent snapshot messages and validates the expected reply type, while preserving import', async () => {
        const send = vi.fn().mockResolvedValueOnce(manifest).mockResolvedValueOnce(page).mockResolvedValueOnce(ok)
            .mockResolvedValueOnce({ version: 1, type: 'history.imported', payload: { added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 } })
        const client = createBackupClient(send)
        expect(await client.createSnapshot({ history: true, vocabulary: false })).toEqual(manifest.payload)
        expect(await client.readSnapshotPage(token, 'history', 0)).toEqual(page.payload)
        await client.releaseSnapshot(token)
        expect(await client.importHistory([backupHistory(1)])).toMatchObject({ added: 1 })
        expect(send.mock.calls.map(([request]) => (request as { type: string }).type)).toEqual(['backup.snapshot.create', 'backup.snapshot.page', 'backup.snapshot.release', 'history.import'])
    })
    it.each([ok, page, { version: 1, type: 'backup.snapshot.created', payload: { token: 'not-a-token', counts: { history: 1 } } }, { ...manifest, version: 2 }])('rejects valid-but-wrong or malformed create reply %j', async (response) => {
        await expect(createBackupClient(() => Promise.resolve(response)).createSnapshot({ history: true, vocabulary: false })).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
    })
    it('refuses the complete page response above the production 4 MiB wire budget', async () => {
        const large = { version: 1, type: 'backup.snapshot.page', payload: { token, block: 'history', offset: 0, total: 11, items: Array.from({ length: 11 }, (_, index) => backupHistory(index, { result: 'a'.repeat(400_000) })) } }
        await expect(createBackupClient(() => Promise.resolve(large)).readSnapshotPage(token, 'history', 0)).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
    })
    it.each(['abort', 'timeout'] as const)('observes %s and releases a late created token through the same original client', async (kind) => {
        vi.useFakeTimers()
        let finish!: (value: unknown) => void
        const send = vi.fn().mockImplementationOnce(() => new Promise<unknown>((resolve) => { finish = resolve })).mockResolvedValue(ok)
        const client = createBackupClient(send)
        const controller = new AbortController()
        const pending = client.createSnapshot({ history: true, vocabulary: false }, controller.signal)
        const failed = expect(pending).rejects.toMatchObject({ error: kind === 'abort' ? { code: 'CANCELLED' } : { reason: 'backup-export-failed' } })
        await Promise.resolve()
        if (kind === 'abort') controller.abort()
        else vi.advanceTimersByTime(BACKUP_SNAPSHOT_MESSAGE_TIMEOUT_MS)
        await failed
        finish(manifest)
        await vi.advanceTimersByTimeAsync(0)
        expect(send).toHaveBeenCalledTimes(2)
        expect(send.mock.calls[1]?.[0]).toEqual({ version: 1, type: 'backup.snapshot.release', payload: { token } })
    })
    it('keeps late rejections observed, passes public errors and does not send an already-cancelled operation', async () => {
        let reject!: (reason: unknown) => void
        const send = vi.fn(() => new Promise<unknown>((_resolve, fail) => { reject = fail }))
        const controller = new AbortController()
        const client = createBackupClient(send)
        const pending = client.createSnapshot({ history: true, vocabulary: false }, controller.signal)
        await Promise.resolve()
        controller.abort()
        await expect(pending).rejects.toMatchObject({ error: { code: 'CANCELLED' } })
        reject(new Error('late transport failure'))
        await Promise.resolve()
        await expect(client.createSnapshot({ history: true, vocabulary: false }, controller.signal)).rejects.toMatchObject({ error: { code: 'CANCELLED' } })
        expect(send).toHaveBeenCalledTimes(1)
        const error = backupExportError('backup-export-expired')
        await expect(createBackupClient(() => Promise.resolve({ version: 1, type: 'error', payload: { error } })).readSnapshotPage(token, 'history', 0)).rejects.toMatchObject({ error })
    })
    it('requires an ok reply to release and translates a transport failure into the export failure reason', async () => {
        await expect(createBackupClient(() => Promise.resolve(manifest)).releaseSnapshot(token)).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
        await expect(createBackupClient(() => Promise.reject(new Error('private cause'))).createSnapshot({ history: true, vocabulary: false })).rejects.toMatchObject({ error: { reason: 'backup-export-failed' } })
    })
})
