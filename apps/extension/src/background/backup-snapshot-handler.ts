import type { BackupSnapshotResponse } from '@limid/contracts/backup-snapshot'
import { BACKUP_EXPORT_PROBLEMS, backupExportError, type BackupExportProblem } from '@limid/contracts/backup-snapshot-limits'
import { toPublicError } from '@limid/core'
import type { BackupParts } from './backup-runtime-api'
import { isExtensionPage, type MessageSenderInfo } from './extension-page'
import type { BackupSnapshotStore } from './backup-snapshot-store'

export function createBackupSnapshotHandler(deps: { extensionId: string; parts: Pick<BackupParts, 'schemas'>; store: BackupSnapshotStore }) {
    const failure = (reason: BackupExportProblem): BackupSnapshotResponse => ({ version: 1, type: 'error', payload: { error: backupExportError(reason) } })
    return (raw: unknown, sender: MessageSenderInfo): Promise<BackupSnapshotResponse> | undefined => {
        if (!isExtensionPage(sender, deps.extensionId, 'options.html')) return undefined
        if (typeof raw !== 'object' || raw === null || !('type' in raw) || typeof raw.type !== 'string' || !raw.type.startsWith('backup.snapshot.')) return undefined
        // Chrome supplies the owner. No URL fallback or owner field from the message.
        if (typeof sender.documentId !== 'string' || !sender.documentId.trim()) return Promise.resolve(failure('backup-export-failed'))
        const parsed = deps.parts.schemas.snapshotRequest.safeParse(raw)
        if (!parsed.success) return Promise.resolve(failure('backup-export-invalid'))
        const owner = sender.documentId
        const run = async (): Promise<BackupSnapshotResponse> => {
            switch (parsed.data.type) {
                case 'backup.snapshot.create':
                    return { version: 1, type: 'backup.snapshot.created', payload: await deps.store.create(owner, parsed.data.payload) }
                case 'backup.snapshot.page': {
                    const { token, block, offset } = parsed.data.payload
                    return { version: 1, type: 'backup.snapshot.page', payload: deps.store.page(owner, token, block, offset) }
                }
                case 'backup.snapshot.release':
                    deps.store.release(owner, parsed.data.payload.token)
                    return { version: 1, type: 'ok' }
            }
        }
        return run().catch((error: unknown) => {
            const safe = toPublicError(error)
            const reason = BACKUP_EXPORT_PROBLEMS.find((value) => value === safe.reason) ?? 'backup-export-failed'
            return failure(reason)
        })
    }
}
