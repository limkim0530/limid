import type { VocabularyItemV1 } from '@limid/contracts'
import type { BackupFileV1 } from '@limid/contracts/backup'
import { vocabularyKey } from '../../src/test-utils/vocabulary-key'

/** Hand-authored golden protection decisions, independent of the production formatter. */
const inputs = [
    { term: 'apple', description: 'First line.\n他说 "hello", 中文。\t🙂\rCR\r\nCRLF', termProtected: false, descriptionProtected: false },
    { term: 'quoted,term', description: "'=1+1 already protected", termProtected: false, descriptionProtected: false },
    { term: '+SUM(1,2)', description: '  =SUM(A1:A2)', termProtected: true, descriptionProtected: true },
    { term: '-dash', description: '\tTab leads.\n**bold** and `code`.', termProtected: true, descriptionProtected: true },
    { term: '@word', description: '<b>literal</b> $E=mc^2$', termProtected: true, descriptionProtected: false },
    { term: '=1+1', description: '', termProtected: true, descriptionProtected: false },
    { term: 'café', description: '组合 Unicode: e\u0301; emoji 🐈; comma, quote ".', termProtected: false, descriptionProtected: false },
    { term: '中文词', description: '## Markdown\n- 列表\n```ts\nconst x = "<tag>";\n```\n\r\n', termProtected: false, descriptionProtected: false },
]
const base = Date.UTC(2026, 10, 1, 12)
export const LEARNING_WORDS: VocabularyItemV1[] = inputs.map((input, index) => ({
    schemaVersion: 1, id: `test-word-${index}`, dedupeKey: vocabularyKey(input.term, 'en'),
    term: input.term, description: input.description, sourceLanguage: 'en', targetLanguage: 'zh-Hans',
    createdAt: base + index, updatedAt: base + 1000 + index, reviewCount: index,
}))
export const LEARNING_FIELDS = inputs.map((input, index) => ({
    id: LEARNING_WORDS[index]!.id, term: input.term, description: input.description,
    csv: [input.termProtected ? `'${input.term}` : input.term, input.descriptionProtected ? `'${input.description}` : input.description],
    anki: [input.term, input.description],
    termProtected: input.termProtected, descriptionProtected: input.descriptionProtected,
})).reverse()
export function learningWordsFile(rows: VocabularyItemV1[] = LEARNING_WORDS): BackupFileV1 {
    return { format: 'limid-backup', formatVersion: 2, exportedAt: '2026-11-14T12:00:00.000Z', appVersion: '0.1.0', includesApiKeys: false, vocabulary: rows }
}
