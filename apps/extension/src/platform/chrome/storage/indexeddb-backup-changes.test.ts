import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { backupHistory, backupVocabulary } from '../../../test-utils/backup'
import { countChangedSince } from './indexeddb-backup-changes'
import { createDatabaseConnection } from './indexeddb-database'
import { createIndexedDbHistoryRepository } from './indexeddb-history-repository'
import { createIndexedDbVocabularyRepository } from './indexeddb-vocabulary-repository'

describe('countChangedSince', () => {
    it('counts words and starred entries updated after the time, never at it, and leaves ordinary history out', async () => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        const all = { history: true, vocabulary: true }
        expect(await countChangedSince(connection, 0, all)).toBe(0)
        const history = createIndexedDbHistoryRepository({ connection, digest: (algorithm, data) => webcrypto.subtle.digest(algorithm, data), createId: () => 'unused' })
        const vocabulary = createIndexedDbVocabularyRepository({ connection, createId: () => 'unused' })
        await history.importMany([
            backupHistory(1, { favorite: true, createdAt: 1, updatedAt: 100 }), backupHistory(2, { favorite: true, createdAt: 1, updatedAt: 101 }),
            backupHistory(3, { favorite: true, createdAt: 1, updatedAt: 500 }), backupHistory(4, { favorite: false, createdAt: 1, updatedAt: 500 }),
        ], { maxItems: 100 })
        await vocabulary.importMany([
            backupVocabulary(1, { createdAt: 1, updatedAt: 100 }), backupVocabulary(2, { createdAt: 1, updatedAt: 101 }), backupVocabulary(3, { createdAt: 1, updatedAt: 9_000 }),
        ])
        expect(await countChangedSince(connection, 100, all)).toBe(4)
        expect(await countChangedSince(connection, 101, all)).toBe(2)
        expect(await countChangedSince(connection, 500, all)).toBe(1)
        expect(await countChangedSince(connection, 9_000, all)).toBe(0)
        expect(await countChangedSince(connection, 0, { ...all, history: false })).toBe(3)
        expect(await countChangedSince(connection, 0, { ...all, vocabulary: false })).toBe(3)
    })
})
