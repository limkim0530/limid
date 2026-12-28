import { createHash } from 'node:crypto'

/** Computed independently from the repository, so a key change must be made on purpose. Terms are already normalised. */
export const vocabularyKey = (term: string, sourceLanguage: string): string => createHash('sha256')
    .update(JSON.stringify(['limid.vocabulary-key', 2, sourceLanguage.split('-')[0]!.toLowerCase(), term.toLowerCase()])).digest('hex')
