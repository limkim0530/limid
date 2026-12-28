import { afterEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_RUNTIME_KEY, type BackupRuntime, type BackupRuntimeDeps } from './backup-runtime-api'
import { BACKUP_PARTS, createBackupGate } from './load-backup-runtime'

const options = { id: 'ext', url: 'chrome-extension://ext/options.html' }
const check = { version: 1, type: 'backup.reminder.check' }

function setup(script = true) {
    const runtime = vi.fn<BackupRuntime>(async () => ({ version: 1, type: 'ok' }))
    const create = vi.fn(() => runtime)
    const importScripts = vi.fn(() => { if (script) vi.stubGlobal(BACKUP_RUNTIME_KEY, create) })
    vi.stubGlobal('importScripts', importScripts)
    const deps = { extensionId: 'ext' } as unknown as BackupRuntimeDeps
    return { runtime, create, importScripts, deps, gate: createBackupGate(deps) }
}
afterEach(() => { vi.unstubAllGlobals() })

describe('createBackupGate', () => {
    it('loads the script once, and only for backup messages', async () => {
        const { gate, runtime, create, importScripts, deps } = setup()
        for (const message of [undefined, null, 'backup.snapshot.create', {}, { type: 1 }, { type: 'history.count' }, { type: 'backup.other' }]) expect(gate(message, options)).toBeUndefined()
        expect(importScripts).not.toHaveBeenCalled()
        await gate(check, options)
        await gate({ version: 1, type: 'backup.snapshot.create' }, options)
        expect(importScripts).toHaveBeenCalledExactlyOnceWith('backup-runtime.js')
        expect(create).toHaveBeenCalledExactlyOnceWith(deps, BACKUP_PARTS)
        expect(runtime.mock.calls).toEqual([[check, options], [{ version: 1, type: 'backup.snapshot.create' }, options]])
    })

    it('rejects a request when the script is missing', async () => {
        await expect(setup(false).gate(check, options)).rejects.toThrow('backup-runtime.js')
    })
})
