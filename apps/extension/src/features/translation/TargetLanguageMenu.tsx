import type { AutoTargets, Locale } from '@limid/contracts'
import { useMemo, type RefObject } from 'react'
import { languageName, languageOptions } from '../../i18n/language-names'
import { commonMessages } from '../../i18n/messages/common'
import { useMessages } from '../../i18n/react'
import { CardMenu } from '../../ui/CardMenu'
import { CheckIcon } from '../../ui/icons'

export interface TargetLanguageMenuProps {
    trigger: RefObject<HTMLButtonElement | null>
    open: boolean
    disabled: boolean
    /** What this request asked for: `auto` or a language. */
    choice: string
    /** The language of the result; still `auto` until the worker has decided. */
    target: string
    pair: AutoTargets
    onOpen: (open: boolean) => void
    onChoose: (language: string) => void
}

/** Typed letters match the name shown, the English name or the code, so Chinese names are reachable without an IME. */
function findLanguage(typed: string, codes: readonly string[], locale: Locale): string | undefined {
    const starts = (text: string): boolean => text.toLowerCase().startsWith(typed)
    return codes.find(code => starts(languageName(code, locale)) || starts(languageName(code, 'en'))) ?? codes.find(starts)
}

/** The second half of a card's direction, "→ English": shows the actual target and changes it for this text only. */
export function TargetLanguageMenu({ trigger, open, disabled, choice, target, pair, onOpen, onChoose }: TargetLanguageMenuProps) {
    const t = useMessages(commonMessages)
    const automatic = t.t('language.autoTarget')
    const text = target === 'auto' ? automatic : languageName(target, t.locale)
    const others = useMemo(() => languageOptions(t.locale).map(([code]) => code).filter(code => code !== pair.first && code !== pair.second), [t.locale, pair.first, pair.second])
    const item = (language: string) => {
        const name = language === 'auto' ? automatic : languageName(language, t.locale)
        const chosen = language === choice
        return <button key={language} type="button" className="ai-btn" data-value={language} aria-current={chosen} tabIndex={-1} disabled={disabled}
            title={language === 'auto' ? `${name} · ${languageName(pair.first, t.locale)} ⇄ ${languageName(pair.second, t.locale)}` : name}
            onClick={() => { onOpen(false); trigger.current?.focus(); if (!chosen) onChoose(language) }}>
            <span>{name}</span>{chosen ? <CheckIcon /> : null}</button>
    }
    return <CardMenu trigger={trigger} className="ai-card__target-menu" buttonClassName="ai-card__target" open={open} disabled={disabled} value={choice}
        label={t.t('language.target')} title={`${t.t('language.target')} · ${text}`} text={text} onOpen={onOpen}
        find={typed => findLanguage(typed, [pair.first, pair.second, ...others], t.locale)}>
        {open ? <>{item('auto')}<hr />{item(pair.first)}{item(pair.second)}<hr />{others.map(item)}</> : null}
    </CardMenu>
}
