import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { createHash, webcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { HistoryItemV1, NewHistoryEntry } from '@limid/contracts'
import { completion, createDatabaseConnection, HISTORY_STORE, promisify } from './indexeddb-database'
import { createIndexedDbHistoryRepository } from './indexeddb-history-repository'
import { historyDedupeKey } from './history-dedupe-key'

const entry: NewHistoryEntry = { text: 'careful', result: 'original', outputRenderingFormat: 'text', sourceLanguage: 'auto', targetLanguage: 'en', actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'Provider', modelId: 'm', surface: 'workbench', usage: { inputTokens: 10, outputTokens: 20 }, resultTruncated: false }
const independentKey = (value: NewHistoryEntry): string => createHash('sha256').update(JSON.stringify(['limid.history-key', 2, value.actionId, value.sourceLanguage, value.targetLanguage, value.text, ...(value.contextualLookup ? [['contextual-lookup', value.contextualLookup.start, value.contextualLookup.end]] : []), ...(value.wordLookup === 'details' ? [['word-lookup', 'details']] : [])])).digest('hex')
const make = (collision = false) => {
    const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
    let sequence = 0
    const repository = createIndexedDbHistoryRepository({ connection, createId: () => `h${++sequence}`, now: () => ++sequence, digest: collision ? async () => new Uint8Array(32).buffer : (algorithm, data) => webcrypto.subtle.digest(algorithm, data) })
    const raw = async (): Promise<unknown[]> => { const db = await connection.open(), transaction = db.transaction(HISTORY_STORE), done = completion(transaction), rows: unknown[] = await promisify(transaction.objectStore(HISTORY_STORE).getAll()); await done; return rows }
    return { repository, connection, raw }
}
describe('current details history identity and merge', () => {
    it('keeps same-word ordinary/details and contextual identities apart and preserves stars on details retry', async () => {
        const test = make(), inputs = [entry, { ...entry, wordLookup: 'details' as const }, { ...entry, text: 'The careful reader.', contextualLookup: { start: 4, end: 11 } }]
        const rows = await Promise.all(inputs.map(value => test.repository.record(value, { maxItems: 100 })))
        expect(rows.map(row => row.dedupeKey)).toEqual(inputs.map(independentKey)); expect(new Set(rows.map(row => row.id)).size).toBe(3)
        await test.repository.setFavorite(rows[1]!.id, true)
        const retried = await test.repository.record({ ...inputs[1]!, result: 'new full definition' }, { maxItems: 100 })
        expect(retried).toMatchObject({ id: rows[1]!.id, createdAt: rows[1]!.createdAt, favorite: true, wordLookup: 'details' }); expect((await test.repository.list({ limit: 100 })).items).toHaveLength(3)
        expect((await test.connection.open()).version).toBe(3)
    })
    it('recomputes a mixed current file, unions details stars/recency, and repeated import is a no-op', async () => {
        const source = make(), rows = await Promise.all([entry, { ...entry, wordLookup: 'details' as const }].map(value => source.repository.record(value, { maxItems: 100 })))
        const target = make(), files = rows.map(row => ({ ...row, dedupeKey: 'f'.repeat(64), favorite: row.wordLookup === 'details' }))
        expect(await target.repository.importMany(files, { maxItems: 100 })).toMatchObject({ added: 2, updated: 0 })
        const imported = (await target.repository.list({ limit: 100 })).items
        expect(imported.map(row => row.dedupeKey).sort()).toEqual(files.map(independentKey).sort())
        const before = await target.raw()
        expect(await target.repository.importMany(files, { maxItems: 100 })).toMatchObject({ added: 0, updated: 0, skipped: 2 }); expect(await target.raw()).toEqual(before)
        const details = imported.find(row => row.wordLookup === 'details')!
        await target.repository.importMany([{ ...details, id: 'incoming', updatedAt: details.updatedAt + 10, result: 'newer', favorite: false }], { maxItems: 100 })
        expect((await target.repository.list({ limit: 100 })).items.find(row => row.wordLookup)).toMatchObject({ id: details.id, favorite: true, result: 'newer' })
    })
    it('rejects a digest collision with a different mode before an overwrite or batch commit', async () => {
        const test = make(true)
        await test.repository.record(entry, { maxItems: 100 }); const before = await test.raw()
        await expect(test.repository.record({ ...entry, wordLookup: 'details' }, { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
        const row: HistoryItemV1 = { ...entry, schemaVersion: 1, id: 'incoming', dedupeKey: '0'.repeat(64), favorite: false, createdAt: 1, updatedAt: 20, wordLookup: 'details' }
        await expect(test.repository.importMany([row], { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' }); expect(await test.raw()).toEqual(before)
        expect(await historyDedupeKey({ ...entry, wordLookup: 'details' }, (algorithm, data) => webcrypto.subtle.digest(algorithm, data))).toBe(independentKey({ ...entry, wordLookup: 'details' }))
    })
})
