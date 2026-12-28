import { DEFAULT_SETTINGS, type Settings } from '@limid/contracts'
import { BACKUP_FORMAT, ENCRYPTED_KEYS_ALGORITHM, MAX_BACKUP_FILE_BYTES, type BackupFileV1, type EncryptedKeys } from '@limid/contracts/backup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_SETTINGS } from '../../../test-utils/fakes'
import { backupHistory as historyItem, backupVocabulary as vocabularyItem } from '../../../test-utils/backup'
import { backupFileName, buildBackup, buildBackupBlob, collectKeys, downloadBlob, redactApiKeys, serializeBackup } from './build-backup'


const twoProviders: Settings = {
    ...TEST_SETTINGS,
    providers: [TEST_SETTINGS.providers[0]!, { ...TEST_SETTINGS.providers[0]!, id: 'p2', name: 'Local', dialect: 'custom', apiKey: '' }],
}

const ENVELOPE: EncryptedKeys = { algorithm: ENCRYPTED_KEYS_ALGORITHM, iterations: 600_000, salt: 'c2FsdA==', iv: 'aXY=', data: 'ZGF0YQ==' }

describe('buildBackup', () => {
    it.each([undefined, ENVELOPE])('rejects present null or incomplete Settings before key transformation (encrypted keys=%j)', async (encryptedKeys) => {
        const { history: _history, ...missingHistory } = TEST_SETTINGS
        const { included: _included, ...missingIncluded } = TEST_SETTINGS.sites
        for (const settings of [null, missingHistory, { ...TEST_SETTINGS, sites: missingIncluded }]) {
            const before = structuredClone(settings)
            let failure: unknown
            try {
                buildBackup({ settings: settings as Settings, history: [historyItem(0)], vocabulary: [vocabularyItem(0)], encryptedKeys, exportedAt: new Date(0), appVersion: '0.1.0' })
            } catch (reason) { failure = reason }
            expect(failure).toMatchObject({ error: { reason: 'backup-export-invalid' } })
            const file = { format: BACKUP_FORMAT, formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: encryptedKeys !== undefined, settings, encryptedKeys, history: [historyItem(0)], vocabulary: [vocabularyItem(0)] }
            await expect(buildBackupBlob(file as BackupFileV1)).rejects.toMatchObject({ error: { reason: 'backup-export-invalid' } })
            expect(settings).toEqual(before)
        }
    })

    it.each([true, false])('exports explicit favorite %s and omits the private index projection', (favorite) => {
        const row = { ...historyItem(1), favorite, resultTruncated: true, favoriteKey: 1 }
        const file = buildBackup({ history: [row], exportedAt: new Date(0), appVersion: '0.1.0' })
        expect(file.history?.[0]?.favorite).toBe(favorite)
        expect(file.history?.[0]?.resultTruncated).toBe(true)
        expect(serializeBackup(file)).not.toContain('favoriteKey')
        expect(row.favoriteKey).toBe(1)
    })
    it('refuses a missing current favorite rather than supplying a flag for the file', () => {
        const { favorite: _favorite, ...missing } = historyItem(1)
        expect(() => buildBackup({ history: [missing as never], exportedAt: new Date(0), appVersion: '0.1.0' })).toThrow()
        expect(missing).not.toHaveProperty('favorite')
    })
    it('writes the header, blanks API keys by default and keeps every other provider field', () => {
        const file = buildBackup({ settings: twoProviders, history: [historyItem(1)], vocabulary: [vocabularyItem(1)], exportedAt: new Date('2026-09-19T12:34:56Z'), appVersion: '0.1.0' })
        expect(file).toMatchObject({ format: BACKUP_FORMAT, formatVersion: 2, exportedAt: '2026-09-19T12:34:56.000Z', appVersion: '0.1.0', includesApiKeys: false })
        expect(file.settings?.providers.map((provider) => provider.apiKey)).toEqual(['', ''])
        expect(file.settings?.providers[0]).toMatchObject({ id: 'p1', name: 'Test Provider', baseUrl: 'https://api.example.com/v1', defaultModelId: 'gpt-4o-mini' })
        expect(file.settings?.revision).toBe(TEST_SETTINGS.revision)
        expect(file.settings).toEqual(redactApiKeys(twoProviders))
        expect(file.history).toHaveLength(1)
        expect(file.vocabulary).toHaveLength(1)
        expect(serializeBackup(file)).not.toContain('sk-test-secret')
        // The input is not mutated.
        expect(twoProviders.providers[0]?.apiKey).toBe('sk-test-secret')
    })

    it('never writes a key as text: the file holds the encrypted block and the header says so', () => {
        const withKeys = buildBackup({ settings: twoProviders, encryptedKeys: ENVELOPE, exportedAt: new Date(0), appVersion: '0.1.0' })
        expect(withKeys).toMatchObject({ includesApiKeys: true, encryptedKeys: ENVELOPE })
        expect(withKeys.settings).toEqual(redactApiKeys(twoProviders))
        expect(serializeBackup(withKeys)).not.toContain('sk-test-secret')
        expect(collectKeys(twoProviders)).toEqual([{ providerId: 'p1', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test-secret' }])
        expect(() => buildBackup({ history: [], encryptedKeys: ENVELOPE, exportedAt: new Date(0), appVersion: '0.1.0' })).toThrow()
        const noSettings = buildBackup({ history: [], exportedAt: new Date(0), appVersion: '0.1.0' })
        expect(noSettings.includesApiKeys).toBe(false)
        expect(noSettings).not.toHaveProperty('settings')
        expect(noSettings).not.toHaveProperty('encryptedKeys')
        expect(noSettings.history).toEqual([])
        expect(noSettings).not.toHaveProperty('vocabulary')
    })

    it('leaves out blocks that were not selected', () => {
        const file = buildBackup({ vocabulary: [vocabularyItem(2)], exportedAt: new Date(0), appVersion: '0.1.0' })
        expect(Object.keys(file).sort()).toEqual(['appVersion', 'exportedAt', 'format', 'formatVersion', 'includesApiKeys', 'vocabulary'])
        expect(buildBackup({ settings: DEFAULT_SETTINGS, exportedAt: new Date(0), appVersion: '0.1.0' }).settings?.providers).toEqual([])
    })

    it('names the file by the local date', () => {
        expect(backupFileName(new Date(2026, 8, 5))).toBe('limid-backup-2026-09-05.json')
        expect(backupFileName(new Date(2026, 11, 25))).toBe('limid-backup-2026-12-25.json')
    })
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function sizedFile(bytes: number): BackupFileV1 {
    const file = buildBackup({ settings: twoProviders, history: Array.from({ length: 170 }, (_, index) => historyItem(index, { result: '' })),
        vocabulary: [vocabularyItem(1)], encryptedKeys: ENVELOPE, exportedAt: new Date(0), appVersion: '0.1.0' })
    let remaining = bytes - new TextEncoder().encode(serializeBackup(file)).byteLength
    for (const item of file.history ?? []) {
        const length = Math.min(400_000, remaining)
        item.result = 'a'.repeat(length)
        remaining -= length
    }
    expect(remaining).toBe(0)
    return file
}

describe('bounded backup file and download', () => {
    it('includes settings, empty blocks, CJK, surrogate pairs, control escapes and every pretty-print byte', async () => {
        const file = buildBackup({ settings: twoProviders, history: [historyItem(0, { text: '中文😀\n\u0000', result: '汉字\t\r\u001f😀', usage: { outputTokens: 12 }, resultTruncated: false })],
            vocabulary: [], exportedAt: new Date(0), appVersion: '0.1.0' })
        const blob = await buildBackupBlob(file)
        expect(await blob.text()).toBe(JSON.stringify(file, null, 2))
        expect(blob.size).toBe(new TextEncoder().encode(JSON.stringify(file, null, 2)).byteLength)
        expect(blob.type).toBe('application/json')
        expect(file.history?.[0]?.dedupeKey).toBe(historyItem(0, { text: '中文😀\n\u0000' }).dedupeKey)
    })
    it('allows exactly the production 64 MiB file limit', async () => {
        const blob = await buildBackupBlob(sizedFile(MAX_BACKUP_FILE_BYTES))
        expect(blob.size).toBe(67_108_864)
    }, 20_000)
    it('refuses one byte above the production limit before any download/URL', async () => {
        await expect(buildBackupBlob(sizedFile(MAX_BACKUP_FILE_BYTES + 1))).rejects.toMatchObject({ error: { reason: 'backup-too-large' } })
    }, 20_000)
    it('yields every 25 rows and observes cancellation while generating, without a URL', async () => {
        const controller = new AbortController()
        const createObjectURL = vi.fn()
        vi.stubGlobal('URL', { createObjectURL })
        const yieldTask = vi.fn(() => { controller.abort(); return Promise.resolve() })
        const file = buildBackup({ history: Array.from({ length: 26 }, (_, index) => historyItem(index)), exportedAt: new Date(0), appVersion: '0.1.0' })
        await expect(buildBackupBlob(file, controller.signal, yieldTask)).rejects.toMatchObject({ name: 'AbortError' })
        expect(yieldTask).toHaveBeenCalledTimes(1)
        expect(createObjectURL).not.toHaveBeenCalled()
    })
    it('yields on one MiB before 25 rows and checks the final Blob size independently', async () => {
        const yieldTask = vi.fn(() => Promise.resolve())
        const file = buildBackup({ history: [historyItem(1, { result: '汉'.repeat(400_000) })], exportedAt: new Date(0), appVersion: '0.1.0' })
        await buildBackupBlob(file, undefined, yieldTask)
        expect(yieldTask).toHaveBeenCalledTimes(1)
        const NativeBlob = Blob
        vi.stubGlobal('Blob', class extends NativeBlob { override get size(): number { return super.size + 1 } })
        await expect(buildBackupBlob(file)).rejects.toMatchObject({ error: { reason: 'backup-too-large' } })
    })
    it('removes the anchor and revokes a failed download URL; defers normal revoke', () => {
        vi.useFakeTimers()
        const revoke = vi.fn()
        vi.stubGlobal('URL', { createObjectURL: () => 'blob:backup', revokeObjectURL: revoke })
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementationOnce(() => { throw new Error('download denied') }).mockImplementation(() => undefined)
        expect(() => downloadBlob(new Blob(['{}']), 'backup.json')).toThrow('download denied')
        expect(document.querySelector('a[download]')).toBeNull()
        expect(revoke).toHaveBeenCalledTimes(1)
        downloadBlob(new Blob(['{}']), 'backup.json')
        expect(click).toHaveBeenCalledTimes(2)
        expect(revoke).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(60_000)
        expect(revoke).toHaveBeenCalledTimes(2)
    })
})
