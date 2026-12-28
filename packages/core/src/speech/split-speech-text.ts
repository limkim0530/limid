/**
 * Turns a result into the pieces a speech voice reads one after another.
 *
 * Some Chrome voices stop in the middle of a long utterance, and reading can
 * only be cancelled between two pieces, so every piece has a length limit.
 * Each piece takes as much text as the limit allows and ends at the last good
 * place to pause: after a sentence or line, else after a clause, else between
 * words.
 *
 * Pure: no DOM, no `speechSynthesis`.
 */
export interface SplitSpeechTextOptions {
    /** Longest piece (in code points) once it contains a Han character. Default 100. */
    maxHanChunkLength?: number
    /** Longest piece (in code points) for other text. Default 200. */
    maxChunkLength?: number
}

export const DEFAULT_MAX_HAN_CHUNK_LENGTH = 100
export const DEFAULT_MAX_CHUNK_LENGTH = 200

const QUOTE = /^[\s>]+/
/** An opening code fence; one that closes on the same line is inline code. */
const FENCE = /^(`{3}|~{3})(?!.*\1)/
/** Rules, table separators and other lines made of markup only. */
const MARKUP_LINE = /^[\s|:=*_~-]*$/
const LINE_MARKER = /^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s)\s*/
/** In order: image, link, code, tag, address. Only the link label and the code are read. */
const INLINE_MARKUP = /!\[[^\]]*\]\([^)]*\)|\[(?<label>[^\]]+)\]\([^)]*\)|`(?<code>[^`]*)`|<\/?[A-Za-z][^>]*>|https?:\/\/[^\s<>，。；：！？、）」』\p{Script=Han}]+(?<![.,;:!?)])/gu
const EMPHASIS = /\*+|_+|~~/g
/** Emoji with their modifiers, arrows, box drawing, geometric shapes and dingbats. Joiners elsewhere belong to the script. */
const PICTOGRAPH = /[\p{Extended_Pictographic}\p{Regional_Indicator}←-⇿─-➿][\p{Emoji_Modifier}\ufe0f\u200d]*|\ufe0f\u20e3?/gu

/** `2*3`, `a * b` and `snake_case` are text; other asterisks and underscores mark emphasis. */
function isOrdinaryMark(mark: string, before: string, after: string): boolean {
    if (mark.startsWith('_')) return /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after)
    return mark === '*' && (/\d/.test(before) && /\d/.test(after) || before === ' ' && after === ' ')
}

function readableLine(line: string): string {
    let rest = line
    while (LINE_MARKER.test(rest)) rest = rest.replace(LINE_MARKER, '')
    return rest
        .replace(INLINE_MARKUP, (...match) => {
            const { label, code } = match.at(-1) as { label?: string; code?: string }
            return label ?? code ?? ' '
        })
        .replace(EMPHASIS, (mark, at: number, whole: string) => isOrdinaryMark(mark, whole.charAt(at - 1), whole.charAt(at + mark.length)) ? mark : '')
        .replace(PICTOGRAPH, '')
        .replace(/\s+/g, ' ')
        .trim()
}

/** The words of a Markdown text, one line per source line. Code blocks, addresses, images and tags are not read. */
export function stripMarkdownForSpeech(text: string): string {
    const lines = text.split(/\r?\n/)
    const spoken: string[] = []
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? ''
        const fence = FENCE.exec(line.replace(QUOTE, ''))?.[1]
        if (fence) {
            const end = lines.findIndex((other, at) => at > index && other.replace(QUOTE, '').startsWith(fence))
            // A fence that is never closed hides nothing: the text after it is still read.
            if (end > 0) index = end
            continue
        }
        const readable = MARKUP_LINE.test(line) ? '' : readableLine(line)
        if (readable) spoken.push(readable)
    }
    return spoken.join('\n')
}

/** Places to end a piece, best first. A full stop needs a space after it, which leaves 3.14 and example.com whole. */
const PAUSES: readonly RegExp[] = [
    /(?:[。！？；…]|[.!?;](?=["'”’」』）)\]]*(?:\s|$)))["'”’」』）)\]]*|(?=\n)/gu,
    /[，、：]|[,:](?=\s)/gu,
    /(?=\s)/gu,
]

/** Index after the longest piece that may start at `start`. */
function furthestEnd(text: string, start: number, maxHan: number, max: number): number {
    let end = start
    let length = 0
    let limit = max
    for (const char of text.slice(start, start + 2 * Math.max(maxHan, max))) {
        if (/\p{Script=Han}/u.test(char)) limit = maxHan
        if (length >= limit) return end
        length += 1
        end += char.length
    }
    return end
}

/** Pieces to speak in order. */
export function splitSpeechText(text: string, options: SplitSpeechTextOptions = {}): string[] {
    const maxHan = options.maxHanChunkLength ?? DEFAULT_MAX_HAN_CHUNK_LENGTH
    const max = options.maxChunkLength ?? DEFAULT_MAX_CHUNK_LENGTH
    const readable = stripMarkdownForSpeech(text)
    const pauses = PAUSES.map((pattern) => Array.from(readable.matchAll(pattern), (match) => match.index + match[0].length))
    const pieces: string[] = []
    let start = 0
    while (start < readable.length) {
        const furthest = furthestEnd(readable, start, maxHan, max)
        let end = furthest
        if (furthest < readable.length) {
            for (const [rank, places] of pauses.entries()) {
                // A clause or word break early in the piece would leave a fragment; a sentence may be short.
                const earliest = rank === 0 ? start : start + (furthest - start) / 2
                const place = places.filter((at) => at > earliest && at <= furthest).at(-1)
                if (place !== undefined) {
                    end = place
                    break
                }
            }
        }
        const piece = readable.slice(start, end).replaceAll('\n', ' ').trim()
        if (piece) pieces.push(piece)
        start = end
        while (/\s/.test(readable.charAt(start))) start += 1
    }
    return pieces
}
