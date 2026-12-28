import type { AutoTargets, TranslationLanguage } from '@limid/contracts'
import { primaryLanguage } from '@limid/contracts/language-code'
import { LANGUAGE_NAMES } from './language-names'
import { languageMatchesScript, scriptCounts } from './language-script'

export interface LanguageDetection {
    isReliable: boolean
    languages: { language: string; percentage: number }[]
}
export interface LanguageDetectionOutcome {
    result?: LanguageDetection
    reason?: 'detection-failed'
}
export interface TranslationLanguageIntent {
    text: string
    sourceLanguage: string
    targetLanguage: string
    autoTargets?: AutoTargets | undefined
    lookupSourceLanguage?: string | undefined
}

const ALIASES: Readonly<Record<string, string>> = { iw: 'he', fil: 'tl', nb: 'no', nn: 'no' }
/** Only known detector codes count as evidence; generic Chinese stays generic. */
export function detectedLanguageCode(code: string): string | undefined {
    const normalized = code.toLowerCase()
    if (normalized === 'und' || normalized === 'auto') return undefined
    const direct = Object.keys(LANGUAGE_NAMES).find(known => known.toLowerCase() === normalized)
    if (direct) return direct
    const main = ALIASES[primaryLanguage(normalized)] ?? primaryLanguage(normalized)
    return main === 'zh' || LANGUAGE_NAMES[main] !== undefined ? main : undefined
}

/** Words an English sentence can hardly avoid, but which rarely come along with a term in a Chinese one. */
const ENGLISH_FUNCTION_WORDS = new Set(('the is are was were do does did you he she it we they my your his her our their '
    + 'what how why when where who this that these those').split(' '))

/** "IT" and "WHO" are names, and a lone "i" is a variable. */
function hasEnglishGrammar(text: string): boolean {
    return (text.match(/\p{Script=Latin}+/gu) ?? []).some(word => word === 'I' || word !== word.toUpperCase() && ENGLISH_FUNCTION_WORDS.has(word.toLowerCase()))
}

/**
 * A preference-based direction assumption, restricted to the Chinese/English pair. Chinese texts carry English terms
 * far more often than the reverse, so few characters decide for Chinese unless the English part is a sentence.
 */
export function assumePreferredSource(text: string, pair: AutoTargets): string | undefined {
    const first = primaryLanguage(pair.first), second = primaryLanguage(pair.second)
    if (!(first === 'zh' && second === 'en' || first === 'en' && second === 'zh')) return undefined
    const { total, han, latin, kana, hangul } = scriptCounts(text)
    if (!total || kana || hangul) return undefined
    const others = total - han
    const chinese = latin > 1 && hasEnglishGrammar(text) ? han >= others * 2 : han * 2 >= others
    if (chinese) return first === 'zh' ? pair.first : pair.second
    if (latin * 10 >= others * 7) return first === 'en' ? pair.first : pair.second
    return undefined
}

/** The worker calls this with the already captured text and local evidence, never a model response. */
export function resolveTranslationLanguage(input: TranslationLanguageIntent, translate: boolean, detection: LanguageDetectionOutcome = {}): TranslationLanguage {
    const explicit = input.sourceLanguage !== 'auto' ? input.sourceLanguage : undefined
    const hint = input.lookupSourceLanguage && detectedLanguageCode(input.lookupSourceLanguage)
    /** A word taken from a result is in the result's language unless its script says otherwise. */
    const context = !explicit && hint && languageMatchesScript(input.text, hint) ? hint : undefined
    if (input.targetLanguage !== 'auto') return {
        targetLanguage: input.targetLanguage,
        ...(explicit ? { sourceLanguage: explicit, sourceKind: 'explicit' }
            : context ? { sourceLanguage: context, sourceKind: 'context' } : { sourceKind: 'unknown' }),
    }
    const pair = input.autoTargets
    if (!pair) throw new Error('Automatic translation requires its captured language pair.')
    if (!translate) return {
        targetLanguage: pair.first,
        ...(explicit ? { sourceLanguage: explicit, sourceKind: 'explicit' } : { sourceKind: 'unknown' }),
    }
    const direction = (source: string) => primaryLanguage(source) === primaryLanguage(pair.first) ? pair.second : pair.first
    if (explicit) return { targetLanguage: direction(explicit), sourceLanguage: explicit, sourceKind: 'explicit' }
    const leading = detection.result?.languages[0]
    const reliable = detection.result?.isReliable === true && leading && Number.isFinite(leading.percentage) && leading.percentage >= 80
        ? detectedLanguageCode(leading.language) : undefined
    if (reliable && languageMatchesScript(input.text, reliable)) return {
        targetLanguage: direction(reliable), sourceLanguage: reliable, sourceKind: 'detected',
    }
    if (context) return { targetLanguage: direction(context), sourceLanguage: context, sourceKind: 'context' }
    const assumed = assumePreferredSource(input.text, pair)
    if (assumed) return {
        targetLanguage: direction(assumed), sourceLanguage: assumed, sourceKind: 'assumed',
        ...(detection.reason ? { reason: detection.reason } : {}),
    }
    return { targetLanguage: pair.first, sourceKind: 'unknown', reason: detection.reason ?? 'ambiguous' }
}
