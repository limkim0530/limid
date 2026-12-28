import type { Locale, TranslationLanguage } from '@limid/contracts'
import { languageName } from '../../i18n/language-names'
import { commonMessages } from '../../i18n/messages/common'
import { useMessages } from '../../i18n/react'
import type { Translator } from '../../i18n/translator'

/** The displayed direction belongs to the result, never to today's defaults or an unrun form. */
export function ResultLanguage({ language }: { language: TranslationLanguage | undefined }) {
    const t = useMessages(commonMessages)
    if (!language) return null
    return <div className="result-language" data-target-language={language.targetLanguage} data-source-kind={language.sourceKind}>
        <p>{resultDirection(language.sourceLanguage ?? 'auto', language.targetLanguage, t.locale)}
            {language.sourceKind === 'assumed' ? <span className="result-language-note">{t.t('language.autoTargetNote', { label: t.t('language.autoTarget') })}</span> : null}</p>
        <ResultLanguageNotes language={language} />
    </div>
}

function resultDirection(from: string, to: string, locale: Locale): string {
    return languageName(from, locale) + ' → ' + languageName(to, locale)
}

/** For a card's title bar: the source's name, and as tooltip the whole direction, even without room for it, and how it was chosen. */
export function cardDirection(from: string, to: string, kind: TranslationLanguage['sourceKind'] | undefined, t: Translator<typeof commonMessages.en>): { source: string; hint: string } {
    const source = languageName(from, t.locale), automatic = t.t('language.autoTarget')
    const direction = `${source} → ${to === 'auto' ? automatic : languageName(to, t.locale)}`
    return { source, hint: kind === 'assumed' ? `${direction} · ${automatic}` : direction }
}

/** Quick displays the pair in its title bar while the explanatory text stays with the result. */
export function ResultLanguageNotes({ language, className = 'result-language-note' }: { language: TranslationLanguage | undefined; className?: string }) {
    const t = useMessages(commonMessages)
    if (!language?.reason || language.reason === 'ambiguous') return null
    return <p className={className}>{t.t(`language.${language.reason}`)}</p>
}
