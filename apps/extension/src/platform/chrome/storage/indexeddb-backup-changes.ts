import { BY_FAVORITE_UPDATED_INDEX, BY_UPDATED_INDEX, HISTORY_STORE, promisify, VOCABULARY_STORE, type DatabaseConnection } from './indexeddb-database'

/** What a sync already keeps elsewhere is not counted. */
export interface CountedBlocks { history: boolean; vocabulary: boolean }

/** Starred history entries and saved words updated after `since`, counted by index without reading a row. */
export async function countChangedSince(connection: DatabaseConnection, since: number, counted: CountedBlocks): Promise<number> {
    const transaction = (await connection.open()).transaction([HISTORY_STORE, VOCABULARY_STORE], 'readonly')
    const [stars, words] = await Promise.all([
        counted.history ? promisify(transaction.objectStore(HISTORY_STORE).index(BY_FAVORITE_UPDATED_INDEX).count(IDBKeyRange.bound([1, since + 1], [2]))) : 0,
        counted.vocabulary ? promisify(transaction.objectStore(VOCABULARY_STORE).index(BY_UPDATED_INDEX).count(IDBKeyRange.lowerBound([since + 1]))) : 0,
    ])
    return stars + words
}
