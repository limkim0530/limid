import { DEFAULT_SETTINGS, type HistoryItemV1, type Settings } from '@limid/contracts'
import { BACKUP_FORMAT, ENCRYPTED_KEYS_ALGORITHM, MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup'
import { describe, expect, it } from 'vitest'
import { TEST_SETTINGS } from '../../../test-utils/fakes'
import { parseBackupFile, parseBackupText, prepareSettingsImport, summarizeBackup } from './parse-backup'
import { buildBackup, redactApiKeys, serializeBackup } from './build-backup'

const historyItem: HistoryItemV1 = { outputRenderingFormat: 'inherit' as const, favorite: false,
    schemaVersion: 1, id: 'h1', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, text: 'Hello', result: '你好',
    sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate', providerId: 'p1', providerName: 'P', modelId: 'm', surface: 'workbench',
}
const envelope = { format: BACKUP_FORMAT, formatVersion: 2, exportedAt: '2026-09-19T12:34:56.000Z', appVersion: '0.1.0', includesApiKeys: false }

const fakeFile = (text: string, size = text.length): Pick<File, 'size' | 'text'> => ({ size, text: () => Promise.resolve(text) })

describe('parseBackupText / parseBackupFile', () => {
    it('round-trips all public fields of ordinary and two contextual histories without saving panel sound state', () => {
        const text = 'The bank is beside the river bank.'
        const items = [
            { ...historyItem, id: 'ordinary', text },
            { ...historyItem, id: 'first', text, favorite: true, resultTruncated: false, usage: { inputTokens: 9, outputTokens: 8 }, contextualLookup: { start: 4, end: 8 } },
            { ...historyItem, id: 'second', text, contextualLookup: { start: text.lastIndexOf('bank'), end: text.lastIndexOf('bank') + 4 } },
        ]
        const before = structuredClone(items)
        const file = buildBackup({ settings: TEST_SETTINGS, history: items, vocabulary: [], exportedAt: new Date(envelope.exportedAt), appVersion: '0.1.0' })
        const parsed = parseBackupText(serializeBackup(file))
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return
        expect(parsed.file.history).toEqual(items)
        expect(parsed.file.settings).toEqual(redactApiKeys(TEST_SETTINGS))
        expect(parsed.file.vocabulary).toEqual([])
        expect(parsed.file.history?.[1]?.contextualLookup).not.toBe(items[1]!.contextualLookup)
        expect(serializeBackup(file)).not.toContain('autoRead')
        expect(items).toEqual(before)
    })

    it.each([null, { start: 3, end: 9 }, { start: 4, end: 50 }])('rejects a bad current range before providing any import summary: %j', (contextualLookup) => {
        const invalid = JSON.stringify({ ...envelope, settings: TEST_SETTINGS, vocabulary: [], history: [{ ...historyItem, text: 'The bank is open.', contextualLookup }] })
        expect(parseBackupText(invalid)).toEqual({ ok: false, reason: 'backup-invalid' })
    })
    it('refuses invalid current Settings even when both database blocks are valid', async () => {
        const { history: _history, ...missingHistory } = TEST_SETTINGS
        const { included: _included, ...missingIncluded } = TEST_SETTINGS.sites
        for (const settings of [null, missingHistory, { ...TEST_SETTINGS, sites: missingIncluded }]) {
            const text = JSON.stringify({ ...envelope, settings, history: [historyItem], vocabulary: [] })
            expect(parseBackupText(text)).toEqual({ ok: false, reason: 'backup-invalid' })
            expect(await parseBackupFile(fakeFile(text))).toEqual({ ok: false, reason: 'backup-invalid' })
        }
    })

    it('parses a file and summarises its blocks, going by the actual keys rather than the header flag', () => {
        const parsed = parseBackupText(JSON.stringify({ ...envelope, includesApiKeys: true, settings: { ...TEST_SETTINGS, providers: [{ ...TEST_SETTINGS.providers[0]!, apiKey: '' }] }, history: [historyItem], vocabulary: [] }))
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return
        expect(parsed.summary).toEqual({ exportedAt: '2026-09-19T12:34:56.000Z', appVersion: '0.1.0', keys: 'none', settings: true, history: 1, vocabulary: 0 })
        expect(summarizeBackup({ ...envelope, formatVersion: 2, settings: TEST_SETTINGS })).toEqual({ exportedAt: envelope.exportedAt, appVersion: '0.1.0', keys: 'plain', settings: true, history: undefined, vocabulary: undefined })
        expect(summarizeBackup({ ...envelope, formatVersion: 2, settings: redactApiKeys(TEST_SETTINGS), encryptedKeys: { algorithm: ENCRYPTED_KEYS_ALGORITHM, iterations: 600_000, salt: 'c2FsdA==', iv: 'aXY=', data: 'ZGF0YQ==' } }).keys).toBe('encrypted')
    })

    it('maps every failure to its sub-code', () => {
        expect(parseBackupText('{ not json')).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(parseBackupText(JSON.stringify({ format: 'other' }))).toEqual({ ok: false, reason: 'backup-not-ours' })
        expect(parseBackupText(JSON.stringify({ ...envelope, formatVersion: 3, history: [] }))).toEqual({ ok: false, reason: 'backup-unsupported' })
        expect(parseBackupText(JSON.stringify(envelope))).toEqual({ ok: false, reason: 'backup-invalid' })
        expect(parseBackupText(JSON.stringify({ ...envelope, history: [{ ...historyItem, text: '' }] }))).toEqual({ ok: false, reason: 'backup-invalid' })
    })

    it('refuses oversized files before reading them and reads the rest as text', async () => {
        let read = false
        const big: Pick<File, 'size' | 'text'> = { size: MAX_BACKUP_FILE_BYTES + 1, text: () => { read = true; return Promise.resolve('{}') } }
        expect(await parseBackupFile(big)).toEqual({ ok: false, reason: 'backup-too-large' })
        expect(read).toBe(false)
        expect(await parseBackupFile(fakeFile(JSON.stringify({ ...envelope, history: [historyItem] }), MAX_BACKUP_FILE_BYTES))).toMatchObject({ ok: true, summary: { history: 1 } })
        expect(await parseBackupFile({ size: 1, text: () => Promise.reject(new Error('unreadable')) })).toEqual({ ok: false, reason: 'backup-invalid' })
    })
})

describe('prepareSettingsImport', () => {
    const provider = TEST_SETTINGS.providers[0]!
    const fromFile: Settings = { ...TEST_SETTINGS, revision: 17, providers: [{ ...provider, apiKey: '' }], translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' } }
    const key = { providerId: provider.id, baseUrl: provider.baseUrl, apiKey: 'sk-unlocked' }

    it('keeps the local key of the same provider and takes the current revision', () => {
        const prepared = prepareSettingsImport(fromFile, { ...TEST_SETTINGS, revision: 3 })
        expect(prepared).toEqual({ settings: { ...fromFile, revision: 3, providers: [{ ...provider, apiKey: 'sk-test-secret' }] }, missing: [], moved: [] })
        expect(fromFile.providers[0]?.apiKey).toBe('')
        expect(fromFile.revision).toBe(17)
    })

    it('prefers a key the file carries, then an unlocked one, over the local key', () => {
        const plain = prepareSettingsImport({ ...fromFile, providers: [{ ...provider, apiKey: 'sk-from-file' }] }, TEST_SETTINGS, [key])
        expect(plain.settings.providers[0]?.apiKey).toBe('sk-from-file')
        expect(prepareSettingsImport(fromFile, TEST_SETTINGS, [key]).settings.providers[0]?.apiKey).toBe('sk-unlocked')
    })

    it('never uses a key at another address than its own, and reports an address that was changed in the file', () => {
        const changed: Settings = { ...fromFile, providers: [{ ...provider, baseUrl: 'https://attacker.example/v1', apiKey: '' }] }
        const prepared = prepareSettingsImport(changed, TEST_SETTINGS, [key])
        expect(prepared.settings.providers[0]).toMatchObject({ baseUrl: 'https://attacker.example/v1', apiKey: '' })
        expect(prepared.moved).toEqual(['Test Provider'])
        // Without an unlocked key there is nothing to compare; the local key still stays at home.
        expect(prepareSettingsImport(changed, TEST_SETTINGS)).toMatchObject({ settings: { providers: [{ apiKey: '' }] }, moved: [] })
        // The same address written differently is the same address.
        const slash: Settings = { ...fromFile, providers: [{ ...provider, baseUrl: provider.baseUrl + '/', apiKey: '' }] }
        expect(prepareSettingsImport(slash, TEST_SETTINGS, [key])).toMatchObject({ settings: { providers: [{ apiKey: 'sk-unlocked' }] }, moved: [] })
    })

    it('names the official endpoints left without a key and still prepares the settings', () => {
        const three: Settings = { ...fromFile, providers: [
            { ...provider, id: 'a', name: 'OpenAI', dialect: 'standard', apiKey: '' },
            { ...provider, id: 'b', name: 'Local proxy', dialect: 'custom', apiKey: '' },
            { ...provider, id: 'c', name: 'Anthropic', dialect: 'standard', apiKey: '' },
        ], defaultProviderId: 'a' }
        const prepared = prepareSettingsImport(three, DEFAULT_SETTINGS)
        expect(prepared.missing).toEqual(['OpenAI', 'Anthropic'])
        expect(prepared.settings.providers.map((item) => item.name)).toEqual(['OpenAI', 'Local proxy', 'Anthropic'])
        // A provider added by hand on this device has another id and does not help.
        expect(prepareSettingsImport(three, { ...TEST_SETTINGS, defaultProviderId: 'z', providers: [{ ...provider, id: 'z' }] }).missing).toEqual(['OpenAI', 'Anthropic'])
        expect(prepareSettingsImport(three, DEFAULT_SETTINGS, [{ ...key, providerId: 'a' }]).missing).toEqual(['Anthropic'])
    })
})
