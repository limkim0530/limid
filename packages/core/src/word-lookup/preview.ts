export const MAX_WORD_PREVIEW_LENGTH = 4096
export const WORD_PARTS_OF_SPEECH = ['noun', 'verb', 'adjective', 'adverb', 'pronoun', 'preposition', 'conjunction', 'interjection', 'article', 'other'] as const
export type WordPartOfSpeech = (typeof WORD_PARTS_OF_SPEECH)[number]
export interface WordPreview {
    phonetic?: string
    meanings: { partOfSpeech: WordPartOfSpeech; definition: string }[]
}

function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function readable(value: unknown, limit: number): value is string {
    return typeof value === 'string' && value.trim().length > 0 && Array.from(value.trim()).length <= limit && !/\p{C}/u.test(value)
}

/** Validate the entire response before copying its whitelist. Never salvage fenced or partial JSON. */
export function parseWordPreview(text: string): WordPreview | undefined {
    if (!text || text.length > MAX_WORD_PREVIEW_LENGTH) return undefined
    let raw: unknown
    try { raw = JSON.parse(text) } catch { return undefined }
    if (!object(raw) || (raw.phonetic !== null && (!readable(raw.phonetic, 120) || Array.from(raw.phonetic).length > 120))
        || !Array.isArray(raw.meanings) || raw.meanings.length < 1 || raw.meanings.length > 3) return undefined
    const meanings: WordPreview['meanings'] = []
    for (const meaning of raw.meanings as unknown[]) {
        if (!object(meaning) || !WORD_PARTS_OF_SPEECH.includes(meaning.partOfSpeech as WordPartOfSpeech) || !readable(meaning.definition, 240)) return undefined
        meanings.push({ partOfSpeech: meaning.partOfSpeech as WordPartOfSpeech, definition: meaning.definition.trim() })
    }
    const preview: WordPreview = { ...(typeof raw.phonetic === 'string' ? { phonetic: raw.phonetic.trim() } : {}), meanings }
    return encodeWordPreview(preview).length <= MAX_WORD_PREVIEW_LENGTH ? preview : undefined
}

export function encodeWordPreview(preview: WordPreview): string {
    return JSON.stringify({ phonetic: preview.phonetic ?? null, meanings: preview.meanings.map(({ partOfSpeech, definition }) => ({ partOfSpeech, definition })) })
}

export function describeWordPreview(term: string, preview: WordPreview): string {
    return [term, ...(preview.phonetic ? [preview.phonetic] : []), ...preview.meanings.map(item => `${item.partOfSpeech}: ${item.definition}`)].join('\n')
}
