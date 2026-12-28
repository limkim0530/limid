import type { TranslationLanguage } from '@limid/contracts'
import { guessLanguageByScript } from '@limid/core/speech'

/** An explicit language wins; for `auto`, a script-based guess only picks a voice, never a prompt language. */
export function resolveSpeechLanguage(configured: string | undefined, text: string): string | undefined {
    if (configured && configured !== 'auto') return configured
    return guessLanguageByScript(text)
}

/** A word taken from a result is read in that result's language, like its explanation. */
export function sourceSpeechLanguage(configured: string | undefined, language: TranslationLanguage | undefined, text: string): string | undefined {
    return resolveSpeechLanguage(language?.sourceKind === 'context' ? language.sourceLanguage : configured, text)
}

const SAMPLES: Readonly<Record<string, string>> = {
    'en': 'This is how Limid reads text aloud.',
    'zh-Hans': '这是 Limid 朗读文本的效果。',
    'zh-Hant': '這是 Limid 朗讀文字的效果。',
    'yue': '呢個係 Limid 朗讀文字嘅效果。',
    'ja': 'これは Limid の読み上げのサンプルです。',
    'ko': '이것은 Limid 의 음성 읽기 예시입니다.',
    'fr': 'Voici comment Limid lit le texte à voix haute.',
    'de': 'So liest Limid Text vor.',
    'es': 'Así es como Limid lee el texto en voz alta.',
    'it': 'Ecco come Limid legge il testo ad alta voce.',
    'pt': 'É assim que o Limid lê o texto em voz alta.',
    'ru': 'Так Limid читает текст вслух.',
    'ar': 'هكذا يقرأ Limid النص بصوت عالٍ.',
    'hi': 'Limid इस तरह पाठ को ज़ोर से पढ़ता है।',
    'th': 'นี่คือวิธีที่ Limid อ่านออกเสียง',
    'vi': 'Đây là cách Limid đọc văn bản thành tiếng.',
}

/** Short sample used by the voice preview in settings. */
export function speechSampleText(language: string): string {
    return SAMPLES[language] ?? SAMPLES[language.split('-')[0] ?? ''] ?? SAMPLES.en ?? ''
}
