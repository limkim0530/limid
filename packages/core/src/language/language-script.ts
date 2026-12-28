/** Writing-system checks as a separate entry point: page bundles use them without the language names or contracts. */
const HAN = /\p{Script=Han}/u
const LATIN = /\p{Script=Latin}/u
/** Script extensions include the prolonged sound mark, which belongs to no single script. */
const KANA = /[\p{scx=Hiragana}\p{scx=Katakana}]/u
const HANGUL = /\p{Script=Hangul}/u
const THAI = /\p{Script=Thai}/u
const LETTER = /\p{L}/u
/** Keeps "don't", "Next.js" and "E4B" one word. */
const WORD_INNER = /[\p{M}\p{N}'’.\-_]/u

/**
 * The letters that stand for the text's units: every character of a script written without spaces, and the first letter
 * of every word of the others. So "Thinking" weighs as much as one Chinese character, not eight.
 */
function scriptUnits(text: string): string[] {
    const units: string[] = []
    let inWord = false
    for (const character of text) {
        if (!LETTER.test(character)) { inWord &&= WORD_INNER.test(character); continue }
        const single = HAN.test(character) || KANA.test(character) || HANGUL.test(character) || THAI.test(character)
        if (single || !inWord) units.push(character)
        inWord = !single
    }
    return units
}

export function scriptCounts(text: string) {
    let total = 0, han = 0, latin = 0, kana = 0, hangul = 0
    for (const unit of scriptUnits(text)) {
        total += 1
        if (HAN.test(unit)) han += 1
        else if (LATIN.test(unit)) latin += 1
        else if (KANA.test(unit)) kana += 1
        else if (HANGUL.test(unit)) hangul += 1
    }
    return { total, han, latin, kana, hangul }
}

/** A script check rejects obvious contradictions; it never identifies a language. */
export function languageMatchesScript(text: string, language: string): boolean {
    const { total, han, kana, hangul } = scriptCounts(text)
    if (!total) return true
    const main = language.toLowerCase().split('-')[0] ?? ''
    // Foreign names and terms are common in these texts, so half of the units is enough.
    if (main === 'zh' || main === 'yue' || main === 'lzh') return !kana && !hangul && han * 2 >= total
    if (main === 'ja') return (han + kana) * 2 >= total
    if (main === 'ko') return (han + hangul) * 2 >= total
    const pattern = ['ru', 'uk', 'bg', 'kk', 'mn'].includes(main) ? /\p{Script=Cyrillic}/u
        : main === 'sr' ? /[\p{Script=Cyrillic}\p{Script=Latin}]/u
            : ['ar', 'fa', 'ur', 'ug'].includes(main) ? /\p{Script=Arabic}/u
                : main === 'he' ? /\p{Script=Hebrew}/u : main === 'el' ? /\p{Script=Greek}/u
                    : main === 'hi' ? /\p{Script=Devanagari}/u : main === 'bn' ? /\p{Script=Bengali}/u
                        : main === 'ta' ? /\p{Script=Tamil}/u : main === 'te' ? /\p{Script=Telugu}/u
                            : main === 'th' ? THAI : LATIN
    return scriptUnits(text).filter(unit => pattern.test(unit)).length * 2 > total
}

/** A word chosen inside a longer text keeps the text's language unless it is written in another script. */
export function termSourceLanguage(term: string, textLanguage: string): string {
    return textLanguage !== 'auto' && languageMatchesScript(term, textLanguage) ? textLanguage : 'auto'
}
