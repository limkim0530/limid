import type { VocabularyItemV1 } from '@limid/contracts'
import type { BackupFileV1 } from '@limid/contracts/backup'
import { vocabularyKey } from '../../src/test-utils/vocabulary-key'

const BASE_TIME = Date.parse('2026-11-01T12:00:00.000Z')
/** Synthetic ASCII terms already normalized; an independent SHA fixture, not the repository's key helper. */
export function vocabularyRow(term: string, index = 0): VocabularyItemV1 {
    return {
        schemaVersion: 1, id: 'file-' + term, dedupeKey: vocabularyKey(term, 'en'),
        term, description: 'Original explanation for ' + term + '.', sourceLanguage: 'en', targetLanguage: 'zh-Hans',
        createdAt: BASE_TIME + index, updatedAt: BASE_TIME + 1000 + index, reviewCount: index + 1,
    }
}
export const NORMAL_VOCABULARY = ['test-alpha', 'test-beta', 'test-gamma'].map((term, index) => vocabularyRow(term, index))
export const NEWER_VOCABULARY: VocabularyItemV1[] = NORMAL_VOCABULARY.map((row) => ({
    ...row, id: 'incoming-' + row.term, term: row.term.toUpperCase(), description: 'Newer explanation for ' + row.term + '.',
    sourceLanguage: 'en-GB', targetLanguage: 'ja', createdAt: row.createdAt + 5000, updatedAt: row.updatedAt + 10000, reviewCount: row.reviewCount + 10,
}))
export const MERGED_VOCABULARY: VocabularyItemV1[] = NEWER_VOCABULARY.map((row, index) => ({
    ...row, id: NORMAL_VOCABULARY[index]!.id, createdAt: NORMAL_VOCABULARY[index]!.createdAt,
}))
export const PARTIAL_VOCABULARY = Array.from({ length: 101 }, (_, index) => vocabularyRow(index === 100 ? 'test-fault' : 'test-partial-' + String(index).padStart(3, '0'), index))
export function vocabularyFile(rows: VocabularyItemV1[]): BackupFileV1 {
    return { format: 'limid-backup', formatVersion: 2, appVersion: '0.1.0', exportedAt: '2026-11-13T12:00:00.000Z', includesApiKeys: false, vocabulary: rows }
}
