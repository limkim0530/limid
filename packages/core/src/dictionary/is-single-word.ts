/**
 * Decide whether a piece of text is one word.
 *
 * Uses `Intl.Segmenter` (ECMA-402; Chrome 116 and Node 22 both ship it) with
 * word granularity: the trimmed text must produce exactly one word-like
 * segment. Language independent because the source language is usually
 * `auto`. Without a segmenter the answer is `false`, so dictionary mode
 * degrades to plain translation instead of guessing.
 */
export function isSingleWord(text: string): boolean {
    const term = text.trim()
    if (term.length === 0 || /\s/.test(term)) return false
    const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter
    if (typeof Segmenter !== 'function') return false
    let count = 0
    for (const segment of new Segmenter(undefined, { granularity: 'word' }).segment(term)) {
        if (!segment.isWordLike) return false
        count += 1
        if (count > 1) return false
    }
    return count === 1
}
