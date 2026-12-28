import { describe, expect, it } from 'vitest'
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, backupFileV1Schema, ENCRYPTED_KEYS_ALGORITHM, MAX_BACKUP_HISTORY_ITEMS, MAX_BACKUP_VOCABULARY_ITEMS, readBackup } from './backup'
import { HISTORY_MAX_ITEMS } from './feature-settings'
import { DEFAULT_SETTINGS } from './settings-schema'
import { MAX_VOCABULARY_ITEMS } from './vocabulary'

const historyItem = { outputRenderingFormat: 'inherit' as const, favorite: false,
    schemaVersion: 1, id: 'h1', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, text: 'Hello', result: '你好',
    sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate', providerId: 'p1', providerName: 'Provider', modelId: 'gpt-4o-mini', surface: 'workbench',
}
const vocabularyItem = {
    schemaVersion: 1, id: 'v1', dedupeKey: 'b'.repeat(64), term: 'serendipity', description: 'explained', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', createdAt: 1, updatedAt: 2, reviewCount: 0,
}
const envelope = { format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, exportedAt: '2026-09-19T12:34:56.000Z', appVersion: '0.1.0', includesApiKeys: false }

describe('backup file contract', () => {
    it('takes encrypted keys only next to the settings and within its bounds', () => {
        const encryptedKeys = { algorithm: ENCRYPTED_KEYS_ALGORITHM, iterations: 600_000, salt: 'c2FsdA==', iv: 'aXY=', data: 'ZGF0YQ==' }
        const file = { ...envelope, includesApiKeys: true, settings: DEFAULT_SETTINGS, encryptedKeys }
        expect(readBackup(file)).toEqual({ ok: true, file })
        expect(readBackup({ ...envelope, encryptedKeys, history: [historyItem] })).toEqual({ ok: false, reason: 'backup-invalid' })
        for (const bad of [{ iterations: 99_999 }, { iterations: 5_000_001 }, { algorithm: 'none' }, { data: 'not base64!' }, { salt: '' }]) {
            expect(readBackup({ ...file, encryptedKeys: { ...encryptedKeys, ...bad } })).toEqual({ ok: false, reason: 'backup-invalid' })
        }
    })
    it('rejects renamed built-in Settings before valid database blocks but preserves raw history metadata', () => {
        const rawHistory = { ...historyItem, actionName: 'Recorded result metadata' }
        const settings = { ...DEFAULT_SETTINGS, actions: DEFAULT_SETTINGS.actions.map(action => action.id === 'translate' ? { ...action, name: '翻译' } : action) }
        const bad = { ...envelope, settings, history: [rawHistory], vocabulary: [vocabularyItem] }
        const before = structuredClone(bad)
        expect(readBackup(bad)).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(bad).toEqual(before)
        expect(backupFileV1Schema.parse({ ...envelope, history: [rawHistory] }).history).toEqual([rawHistory])
    })
    it('rejects a present incomplete or null Settings block before selecting any valid database block', () => {
        const { history: _history, ...missingHistory } = DEFAULT_SETTINGS
        const { included: _included, ...missingIncluded } = DEFAULT_SETTINGS.sites
        for (const settings of [null, missingHistory, { ...DEFAULT_SETTINGS, sites: missingIncluded }]) {
            const file = { ...envelope, settings, history: [historyItem], vocabulary: [vocabularyItem] }
            const before = structuredClone(file)
            expect(readBackup(file)).toEqual({ ok: false, reason: 'backup-invalid' })
            expect(file).toEqual(before)
        }
        expect(readBackup({ ...envelope, history: [historyItem], vocabulary: [vocabularyItem] }).ok).toBe(true)
    })

    it.each([undefined, null, 0, 1, 'false'])('refuses an invalid current history flag %j before any block selection', (favorite) => {
        expect(readBackup({ ...envelope, settings: DEFAULT_SETTINGS, history: [{ ...historyItem, favorite }], vocabulary: [vocabularyItem] })).toEqual({ ok: false, reason: 'backup-invalid' })
    })
    it('refuses an actually missing current history flag in the full envelope', () => {
        const { favorite: _favorite, ...missing } = historyItem
        expect(readBackup({ ...envelope, history: [missing], vocabulary: [vocabularyItem] })).toEqual({ ok: false, reason: 'backup-invalid' })
    })
    it('accepts distinct legal NUL identities with a shared untrusted source key in V1 files', () => {
        const dedupeKey = 'f'.repeat(64)
        const history = [
            { ...historyItem, id: 'a', dedupeKey, actionId: 'a\0auto', sourceLanguage: 'en', targetLanguage: 'zh-Hans', text: 'passage' },
            { ...historyItem, id: 'b', dedupeKey, actionId: 'a', sourceLanguage: 'auto', targetLanguage: 'en', text: 'zh-Hans\0passage' },
        ]
        const parsed = readBackup(JSON.parse(JSON.stringify({ ...envelope, history })))
        expect(parsed).toEqual({ ok: true, file: { ...envelope, history } })
    })
    it.each([true, false, undefined])('round-trips %s result truncation in the current V2 format', (resultTruncated) => {
        const value = { ...envelope, history: [{ ...historyItem, ...(resultTruncated === undefined ? {} : { resultTruncated }) }] }
        const parsed = readBackup(JSON.parse(JSON.stringify(value)))
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return
        expect(parsed.file.formatVersion).toBe(2)
        expect(parsed.file.history?.[0]?.resultTruncated).toBe(resultTruncated)
    })
    it('reads a file with any subset of blocks and strips unknown fields', () => {
        const all = readBackup({ ...envelope, settings: DEFAULT_SETTINGS, history: [historyItem], vocabulary: [vocabularyItem], extra: 'ignored' })
        expect(all.ok).toBe(true)
        if (!all.ok) return
        expect(all.file).not.toHaveProperty('extra')
        expect(all.file.settings).toEqual(DEFAULT_SETTINGS)
        expect(all.file.history).toHaveLength(1)
        expect(all.file.vocabulary).toHaveLength(1)
        for (const partial of [{ settings: DEFAULT_SETTINGS }, { history: [] }, { vocabulary: [vocabularyItem] }]) {
            expect(readBackup({ ...envelope, ...partial }).ok, JSON.stringify(Object.keys(partial))).toBe(true)
        }
    })

    it('tells a foreign file, an unknown format version and a broken file apart', () => {
        expect(readBackup({ ...envelope, format: 'other', settings: DEFAULT_SETTINGS })).toEqual({ ok: false, reason: 'backup-not-ours' })
        expect(readBackup({ formatVersion: 2 })).toEqual({ ok: false, reason: 'backup-not-ours' })
        expect(readBackup({ ...envelope, formatVersion: 3, settings: DEFAULT_SETTINGS })).toEqual({ ok: false, reason: 'backup-unsupported' })
        expect(readBackup({ ...envelope, formatVersion: '1' })).toEqual({ ok: false, reason: 'backup-unsupported' })
        expect(readBackup(null)).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(readBackup('text')).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(readBackup([])).toEqual({ ok: false, reason: 'backup-invalid' })
        // No block at all.
        expect(readBackup(envelope)).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(backupFileV1Schema.safeParse(envelope).success).toBe(false)
        // A block that fails its item schema.
        expect(readBackup({ ...envelope, history: [{ ...historyItem, text: '' }] })).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(readBackup({ ...envelope, vocabulary: [{ ...vocabularyItem, reviewCount: -1 }] })).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(readBackup({ ...envelope, settings: { ...DEFAULT_SETTINGS, schemaVersion: 1 } })).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(readBackup({ ...envelope, exportedAt: 'x'.repeat(41), settings: DEFAULT_SETTINGS })).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(readBackup({ ...envelope, includesApiKeys: 'no', settings: DEFAULT_SETTINGS })).toEqual({ ok: false, reason: 'backup-invalid' })
    })

    it('refuses blocks above the product limits instead of truncating them', () => {
        expect(MAX_BACKUP_HISTORY_ITEMS).toBe(HISTORY_MAX_ITEMS)
        expect(MAX_BACKUP_VOCABULARY_ITEMS).toBe(MAX_VOCABULARY_ITEMS)
        const history = Array.from({ length: MAX_BACKUP_HISTORY_ITEMS + 1 }, (_, index) => ({ ...historyItem, id: `h${index}` }))
        expect(readBackup({ ...envelope, history })).toEqual({ ok: false, reason: 'backup-too-large' })
        const vocabulary = Array.from({ length: MAX_BACKUP_VOCABULARY_ITEMS + 1 }, (_, index) => ({ ...vocabularyItem, id: `v${index}` }))
        expect(readBackup({ ...envelope, vocabulary })).toEqual({ ok: false, reason: 'backup-too-large' })
        expect(readBackup({ ...envelope, history: history.slice(0, MAX_BACKUP_HISTORY_ITEMS) }).ok).toBe(true)
    })
})
