import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBackupSnapshotStore } from './backup-snapshot-store'
import { createBackupSnapshotHandler } from './backup-snapshot-handler'
import { BACKUP_PARTS } from './load-backup-runtime'

const sender = { id: 'extension', url: 'chrome-extension://extension/options.html', documentId: 'document-a' }
const message = { version: 1, type: 'backup.snapshot.create', payload: { history: true, vocabulary: true } }
afterEach(() => vi.restoreAllMocks())
describe('backup snapshot authorization and safe errors', () => {
    it.each([{ ...sender, id: 'other' }, { ...sender, url: 'chrome-extension://extension/sidepanel.html' }, { ...sender, url: 'https://example.test', tab: {} }, { ...sender, url: 'chrome-extension://other/options.html' }])('does not respond to unprivileged sender %j', (source) => {
        const capture = vi.fn(() => Promise.resolve({ history: [], vocabulary: [] }))
        const handle = createBackupSnapshotHandler({ extensionId: 'extension', parts: BACKUP_PARTS, store: createBackupSnapshotStore({ capture }, { parts: BACKUP_PARTS }) })
        expect(handle(message, source)).toBeUndefined()
        expect(capture).not.toHaveBeenCalled()
    })
    it('requires a real documentId and rejects forged owner/malformed requests before capture', async () => {
        const capture = vi.fn(() => Promise.resolve({ history: [], vocabulary: [] }))
        const handle = createBackupSnapshotHandler({ extensionId: 'extension', parts: BACKUP_PARTS, store: createBackupSnapshotStore({ capture }, { parts: BACKUP_PARTS }) })
        await expect(handle(message, { ...sender, documentId: undefined })).resolves.toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-failed' } } })
        await expect(handle({ ...message, owner: 'forged' }, sender)).resolves.toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-invalid' } } })
        expect(capture).not.toHaveBeenCalled()
    })
    it('routes selected empty blocks and protects cross-document reads/releases, with idempotent cleanup', async () => {
        const store = createBackupSnapshotStore({ capture: () => Promise.resolve({ history: [], vocabulary: [] }) }, { parts: BACKUP_PARTS, createToken: randomUUID })
        const handle = createBackupSnapshotHandler({ extensionId: 'extension', parts: BACKUP_PARTS, store })
        const created = await handle(message, sender)
        expect(created?.type).toBe('backup.snapshot.created')
        if (created?.type !== 'backup.snapshot.created') throw new Error('Missing manifest')
        const token = created.payload.token
        expect(created.payload.counts).toEqual({ history: 0, vocabulary: 0 })
        const release = { version: 1, type: 'backup.snapshot.release', payload: { token } }
        await expect(handle(release, { ...sender, documentId: 'document-b' })).resolves.toEqual({ version: 1, type: 'ok' })
        const page = { version: 1, type: 'backup.snapshot.page', payload: { token, block: 'history', offset: 0 } }
        await expect(handle(page, { ...sender, documentId: 'document-b' })).resolves.toMatchObject({ type: 'error', payload: { error: { reason: 'backup-export-expired' } } })
        await expect(handle(page, sender)).resolves.toMatchObject({ type: 'backup.snapshot.page', payload: { items: [] } })
        await expect(handle(release, sender)).resolves.toEqual({ version: 1, type: 'ok' })
        await expect(handle(release, sender)).resolves.toEqual({ version: 1, type: 'ok' })
    })
    it('never exposes raw failures, source data, tokens or keys in replies', async () => {
        const handle = createBackupSnapshotHandler({ extensionId: 'extension', parts: BACKUP_PARTS, store: createBackupSnapshotStore({ capture: () => Promise.reject(new Error('secret text sk-private')) }, { parts: BACKUP_PARTS }) })
        const response = await handle(message, sender)
        expect(response).toMatchObject({ type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'backup-export-failed', retryable: true } } })
        expect(JSON.stringify(response)).not.toContain('sk-private')
    })
})
