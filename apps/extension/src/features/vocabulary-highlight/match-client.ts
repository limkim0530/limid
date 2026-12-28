import type { VocabularyRequest } from '@limid/contracts'

/** Equals `MAX_VOCABULARY_MATCH_TEXTS` in contracts (locked by a test). */
export const MAX_MATCH_TEXTS = 200
/** One message stays small even when every text is long. */
export const MAX_MATCH_CHARACTERS = 200_000
const MAX_LANGUAGE_LENGTH = 35

export interface MatchText {
    text: string
    language: string
}

/** Ascending pairs of start and end inside a text of this length; anything else is not an answer to this text. */
function isPositions(raw: unknown, length: number): raw is number[] {
    if (!Array.isArray(raw) || raw.length % 2 !== 0) return false
    let previous = 0
    return raw.every((value: unknown, index) => {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < previous || value > length || index % 2 === 1 && value === previous) return false
        previous = value
        return true
    })
}

function readMatches(raw: unknown, texts: readonly MatchText[]): number[][] | undefined {
    const reply = raw as { version?: unknown; type?: unknown; payload?: { matches?: unknown } | null } | null | undefined
    const matches = reply?.version === 1 && reply.type === 'vocabulary.matched' ? reply.payload?.matches : undefined
    return Array.isArray(matches) && matches.length === texts.length && matches.every((value, index) => isPositions(value, texts[index]?.text.length ?? 0))
        ? matches : undefined
}

/** Asks the worker where saved words are. Rejects on any failed or malformed reply; the caller decides about retries. */
export function createMatchClient(send: (message: VocabularyRequest) => Promise<unknown>) {
    return async (texts: readonly MatchText[]): Promise<number[][]> => {
        const matches: number[][] = []
        for (let from = 0; from < texts.length;) {
            const part: MatchText[] = []
            let characters = 0
            for (const { text, language } of texts.slice(from, from + MAX_MATCH_TEXTS)) {
                characters += text.length
                if (part.length > 0 && characters > MAX_MATCH_CHARACTERS) break
                part.push({ text, language: language.length <= MAX_LANGUAGE_LENGTH ? language : 'auto' })
            }
            const reply = readMatches(await send({ version: 1, type: 'vocabulary.match', payload: { texts: part } }), part)
            if (!reply) throw new Error('Saved words are unavailable')
            matches.push(...reply)
            from += part.length
        }
        return matches
    }
}
