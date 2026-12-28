import { isValidContextualLookup, isValidWordLookup, sameContextualLookup, type ContextualLookupRange } from '@limid/contracts'
import { sha256Hex, type DigestLike } from './indexeddb-database'

export type { DigestLike }

/**
 * Raw identity of the same translation, independent of model or result.
 * Digests only locate candidates; repositories must compare these fields.
 */
export interface DedupeKeyParts {
    actionId: string
    sourceLanguage: string
    targetLanguage: string
    text: string
    contextualLookup?: ContextualLookupRange | undefined
    wordLookup?: 'details' | undefined
}

export async function historyDedupeKey(parts: DedupeKeyParts, digest?: DigestLike): Promise<string> {
    const encoded: unknown[] = ['limid.history-key', 2, parts.actionId, parts.sourceLanguage, parts.targetLanguage, parts.text]
    if (parts.contextualLookup !== undefined) {
        if (parts.actionId !== 'translate' || !isValidContextualLookup(parts.text, parts.contextualLookup)) throw new Error('Invalid context lookup identity')
        encoded.push(['contextual-lookup', parts.contextualLookup.start, parts.contextualLookup.end])
    }
    if (parts.wordLookup !== undefined) {
        if (!isValidWordLookup({ ...parts, providerId: 'identity', modelId: 'identity' })) throw new Error('Invalid word lookup identity')
        encoded.push(['word-lookup', 'details'])
    }
    return sha256Hex(JSON.stringify(encoded), digest)
}

export function sameHistoryIdentity(left: DedupeKeyParts, right: DedupeKeyParts): boolean {
    return left.actionId === right.actionId && left.sourceLanguage === right.sourceLanguage
        && left.targetLanguage === right.targetLanguage && left.text === right.text
        && sameContextualLookup(left.contextualLookup, right.contextualLookup)
        && left.wordLookup === right.wordLookup
}
