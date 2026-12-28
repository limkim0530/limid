/** Maximum selection length in Unicode code points. */
export const MAX_TRANSLATION_TEXT_CODE_POINTS = 20_000

/** Cheap UTF-16 upper bound checked before counting code points. */
export const MAX_TRANSLATION_TEXT_LENGTH = MAX_TRANSLATION_TEXT_CODE_POINTS * 2

export function countCodePoints(text: string): number {
    let count = 0
    for (const _codePoint of text) count += 1
    return count
}
