import type { HistoryItemV1, VocabularyItemV1 } from '@limid/contracts'
import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup-limits'
import { backupExportError, backupSnapshotManifestSchema, backupSnapshotPageSchema, backupSnapshotTokenSchema, MAX_BACKUP_SNAPSHOT_PAGE_BYTES, type BackupSnapshotBlock, type BackupSnapshotSelection } from '@limid/contracts/backup-snapshot'
import type { BackupClient } from '../../../platform/chrome/runtime/backup-client'
import { RequestError } from '../../../platform/chrome/runtime/request-error'

export interface SnapshotProgress { block: BackupSnapshotBlock; loaded: number; total: number }
export interface SnapshotData { history?: HistoryItemV1[]; vocabulary?: VocabularyItemV1[] }

/** Fixed manifest/offset pagination; any inconsistency discards the entire export rather than deduplicating it. */
export async function readSnapshot(client: Pick<BackupClient, 'createSnapshot' | 'readSnapshotPage' | 'releaseSnapshot'>, selection: BackupSnapshotSelection,
    signal?: AbortSignal, onProgress?: (progress: SnapshotProgress) => void): Promise<SnapshotData> {
    const invalid = (): RequestError => new RequestError(backupExportError('backup-export-invalid'))
    signal?.throwIfAborted()
    let token: string | undefined
    try {
        const raw = await client.createSnapshot(selection, signal)
        // Retain a valid token for cleanup even if the selection/counts then prove inconsistent.
        const known = backupSnapshotTokenSchema.safeParse(raw.token)
        if (known.success) token = known.data
        const manifest = backupSnapshotManifestSchema.safeParse(raw)
        if (!manifest.success) throw invalid()
        token = manifest.data.token
        signal?.throwIfAborted()
        const { counts } = manifest.data
        if ((counts.history !== undefined) !== selection.history || (counts.vocabulary !== undefined) !== selection.vocabulary) throw invalid()
        const result: SnapshotData = {}
        const encoder = new TextEncoder()
        let bytes = Number(selection.history) * 2 + Number(selection.vocabulary) * 2
        for (const block of ['history', 'vocabulary'] as const) {
            if (!selection[block]) continue
            const total = counts[block]
            if (total === undefined) throw invalid()
            const items: (HistoryItemV1 | VocabularyItemV1)[] = []
            const ids = new Set<string>()
            const keys = new Set<string>()
            onProgress?.({ block, loaded: 0, total })
            while (items.length < total) {
                signal?.throwIfAborted()
                const offset = items.length
                const rawPage = await client.readSnapshotPage(token, block, offset, signal)
                signal?.throwIfAborted()
                if (encoder.encode(JSON.stringify({ version: 1, type: 'backup.snapshot.page', payload: rawPage })).byteLength > MAX_BACKUP_SNAPSHOT_PAGE_BYTES) throw invalid()
                const parsed = backupSnapshotPageSchema.safeParse(rawPage)
                if (!parsed.success) throw invalid()
                const page = parsed.data
                const end = offset + page.items.length
                if (page.token !== token || page.block !== block || page.offset !== offset || page.total !== total || !page.items.length || end > total
                    || (end < total ? page.nextOffset !== end : page.nextOffset !== undefined)) throw invalid()
                for (const item of page.items) {
                    if (ids.has(item.id) || keys.has(item.dedupeKey)) throw invalid()
                    bytes += encoder.encode(JSON.stringify(item)).byteLength + (items.length ? 1 : 0)
                    if (bytes > MAX_BACKUP_FILE_BYTES) throw new RequestError(backupExportError('backup-too-large'))
                    ids.add(item.id)
                    keys.add(item.dedupeKey)
                    items.push(item)
                }
                onProgress?.({ block, loaded: items.length, total })
            }
            if (items.length !== total) throw invalid()
            if (block === 'history') result.history = items as HistoryItemV1[]
            else result.vocabulary = items as VocabularyItemV1[]
        }
        signal?.throwIfAborted()
        return result
    } finally {
        if (token) {
            // Cleanup is best effort and cannot hold completion/cancellation hostage to another message.
            try { void client.releaseSnapshot(token).catch(() => undefined) } catch { /* lease will reclaim it */ }
        }
    }
}
