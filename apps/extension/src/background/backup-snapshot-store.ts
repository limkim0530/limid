import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup-limits'
import {
    BACKUP_SNAPSHOT_CAPTURE_TIMEOUT_MS, BACKUP_SNAPSHOT_IDLE_MS, BACKUP_SNAPSHOT_MAX_AGE_MS,
    MAX_BACKUP_SNAPSHOT_PAGE_BYTES, MAX_BACKUP_SNAPSHOT_PAGE_ITEMS,
} from '@limid/contracts/backup-snapshot-limits'
import type { BackupSnapshotBlock, BackupSnapshotManifest, BackupSnapshotPage, BackupSnapshotSelection } from '@limid/contracts/backup-snapshot'
import type { BackupParts } from './backup-runtime-api'
import { snapshotFailure, type BackupSnapshotReader, type BackupSnapshotRows } from '../platform/chrome/storage/indexeddb-backup-snapshot-reader'

interface Session {
    owner: string
    started: number
    controller: AbortController
    interrupt: () => void
    timer?: ReturnType<typeof setTimeout> | undefined
    ready?: { token: string; rows: BackupSnapshotRows; idleUntil: number } | undefined
}

/** At most one building/ready in-memory snapshot. No storage writes or revision dependencies. */
export function createBackupSnapshotStore(reader: BackupSnapshotReader, options: { parts: Pick<BackupParts, 'schemas'>; now?: () => number; createToken?: () => string }) {
    const now = options.now ?? (() => performance.now())
    let active: Session | undefined
    const dispose = (session: Session): void => {
        if (active !== session) return
        active = undefined
        clearTimeout(session.timer)
        session.controller.abort()
        session.interrupt()
    }
    const deadline = (session: Session): number => Math.min(session.started + BACKUP_SNAPSHOT_MAX_AGE_MS,
        session.ready?.idleUntil ?? session.started + BACKUP_SNAPSHOT_CAPTURE_TIMEOUT_MS)
    const sweep = (): void => { if (active && now() >= deadline(active)) dispose(active) }
    const schedule = (session: Session): void => {
        clearTimeout(session.timer)
        session.timer = setTimeout(() => {
            if (active !== session) return
            sweep()
            if (active === session) schedule(session)
        }, Math.max(1, deadline(session) - now()))
    }
    return {
        async create(owner: string, selection: BackupSnapshotSelection): Promise<BackupSnapshotManifest> {
            sweep()
            if (active) throw snapshotFailure('backup-export-busy')
            let interrupt: () => void = () => undefined
            const interrupted = new Promise<never>((_resolve, reject) => {
                interrupt = () => reject(snapshotFailure('backup-export-failed'))
            })
            const session: Session = { owner, started: now(), controller: new AbortController(), interrupt }
            active = session // Reserve before capture/open or any await; building counts toward the limit.
            schedule(session)
            try {
                const captured = await Promise.race([reader.capture(selection, session.controller.signal), interrupted])
                sweep()
                if (active !== session || session.controller.signal.aborted) throw snapshotFailure('backup-export-failed')
                const rows: BackupSnapshotRows = Object.freeze({
                    ...(selection.history ? { history: Object.freeze((captured.history ?? []).map((row) => Object.freeze({ ...row }))) } : {}),
                    ...(selection.vocabulary ? { vocabulary: Object.freeze((captured.vocabulary ?? []).map((row) => Object.freeze({ ...row }))) } : {}),
                })
                if ((selection.history && !captured.history) || (selection.vocabulary && !captured.vocabulary)) throw snapshotFailure('backup-export-invalid')
                let bytes = 0
                for (const block of ['history', 'vocabulary'] as const) {
                    const values = rows[block]
                    if (values) bytes += 2 + Math.max(0, values.length - 1) + values.reduce((sum, row) => sum + row.byteLength, 0)
                }
                if (bytes > MAX_BACKUP_FILE_BYTES) throw snapshotFailure('backup-too-large')
                const token = options.createToken?.() ?? crypto.randomUUID()
                session.ready = { token, rows, idleUntil: now() + BACKUP_SNAPSHOT_IDLE_MS }
                schedule(session)
                return { token, counts: {
                    ...(rows.history ? { history: rows.history.length } : {}),
                    ...(rows.vocabulary ? { vocabulary: rows.vocabulary.length } : {}),
                } }
            } catch (error) {
                dispose(session) // Identity guard: a late old capture must not clear a newer reservation.
                throw error
            }
        },
        page(owner: string, token: string, block: BackupSnapshotBlock, offset: number): BackupSnapshotPage {
            sweep()
            const session = active
            const ready = session?.ready
            if (!session || !ready || session.owner !== owner || ready.token !== token) throw snapshotFailure('backup-export-expired')
            const rows = ready.rows[block]
            if (!rows || !Number.isInteger(offset) || offset < 0 || offset > rows.length) throw snapshotFailure('backup-export-invalid')
            const total = rows.length
            const encoder = new TextEncoder()
            const payload = (end: number, items: unknown[]) => ({ token, block, offset, total, ...(end < total ? { nextOffset: end } : {}), items })
            let end = offset
            let rowBytes = 0
            while (end < total && end - offset < MAX_BACKUP_SNAPSHOT_PAGE_ITEMS) {
                const row = rows[end]
                if (!row) throw snapshotFailure('backup-export-invalid')
                const candidateBytes = rowBytes + row.byteLength + (end > offset ? 1 : 0)
                const wrapperBytes = encoder.encode(JSON.stringify({ version: 1, type: 'backup.snapshot.page', payload: payload(end + 1, []) })).byteLength
                if (wrapperBytes + candidateBytes > MAX_BACKUP_SNAPSHOT_PAGE_BYTES) break
                rowBytes = candidateBytes
                end += 1
            }
            if (end === offset && offset < total) throw snapshotFailure('backup-export-invalid')
            const parsed = options.parts.schemas.snapshotPage.safeParse(payload(end, rows.slice(offset, end).map((row): unknown => JSON.parse(row.json))))
            if (!parsed.success || encoder.encode(JSON.stringify({ version: 1, type: 'backup.snapshot.page', payload: parsed.data })).byteLength > MAX_BACKUP_SNAPSHOT_PAGE_BYTES) {
                throw snapshotFailure('backup-export-invalid')
            }
            ready.idleUntil = now() + BACKUP_SNAPSHOT_IDLE_MS // Only valid owner/page requests refresh idle time.
            schedule(session)
            return parsed.data
        },
        release(owner: string, token: string): void {
            sweep()
            if (active?.owner === owner && active.ready?.token === token) dispose(active)
        },
    }
}
export type BackupSnapshotStore = ReturnType<typeof createBackupSnapshotStore>
