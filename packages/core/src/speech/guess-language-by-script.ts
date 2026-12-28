/**
 * Script-based language guess, used only to pick a speech voice when the
 * source language is `auto`. Deliberately coarse and deterministic; it is not
 * a language detector for prompts (that remains a separate iteration).
 */
const SCRIPT_LANGUAGES: readonly { language: string; pattern: RegExp }[] = [
    { language: 'ja', pattern: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu },
    { language: 'ko', pattern: /\p{Script=Hangul}/gu },
    { language: 'zh-Hans', pattern: /\p{Script=Han}/gu },
    { language: 'ru', pattern: /\p{Script=Cyrillic}/gu },
    { language: 'ar', pattern: /\p{Script=Arabic}/gu },
    { language: 'he', pattern: /\p{Script=Hebrew}/gu },
    { language: 'th', pattern: /\p{Script=Thai}/gu },
    { language: 'hi', pattern: /\p{Script=Devanagari}/gu },
    { language: 'el', pattern: /\p{Script=Greek}/gu },
    { language: 'en', pattern: /\p{Script=Latin}/gu },
]

/** Returns an application language code, or undefined when the text has no letters. */
export function guessLanguageByScript(text: string): string | undefined {
    const counts = SCRIPT_LANGUAGES.map(({ language, pattern }) => ({ language, count: text.match(pattern)?.length ?? 0 }))
    const total = counts.reduce((sum, item) => sum + item.count, 0)
    if (total === 0) {
        return undefined
    }
    const kana = counts.find((item) => item.language === 'ja')?.count ?? 0
    const han = counts.find((item) => item.language === 'zh-Hans')?.count ?? 0
    // Japanese mixes kanji with kana: any kana inside a CJK-majority text means Japanese, not Chinese.
    if (kana > 0 && (kana + han) * 2 >= total) {
        return 'ja'
    }
    let best: { language: string; count: number } | undefined
    for (const item of counts) {
        if (best === undefined || item.count > best.count) {
            best = item
        }
    }
    return best && best.count > 0 ? best.language : undefined
}
