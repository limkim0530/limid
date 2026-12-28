import type { PublicError } from '@limid/contracts'
import { describeError } from '../../i18n/describe-error'
import type { commonMessages } from '../../i18n/messages/common'
import type { Translator } from '../../i18n/translator'
import { GearIcon, RefreshIcon } from '../../ui/icons'

type CommonTranslator = Translator<typeof commonMessages.en>

/** What went wrong, the same on the selection card and the area recognition card. */
export function CardError({ error, t }: { error: PublicError; t: CommonTranslator }) {
    const { title, text } = describeError(error, t)
    return <div className="ai-card__error" role="alert" data-code={error.code}>
        <strong className="ai-card__error-title">{title}</strong>
        <span>{text}</span>
    </div>
}

/** What to do about it, at the end of the card's bottom row. Each button shows only when its handler is given. */
export function CardRecovery({ t, retryLabel, retryTitle, retryDisabled = false, optionsDisabled = false, onRetry, onOptions }: {
    t: CommonTranslator; retryLabel?: string | undefined; retryTitle?: string | undefined; retryDisabled?: boolean; optionsDisabled?: boolean
    onRetry?: (() => void) | undefined; onOptions?: (() => void) | undefined
}) {
    if (!onRetry && !onOptions) return null
    return <span className="ai-card__recovery">
        {onRetry ? <button type="button" className="ai-btn ai-card__soft" title={retryTitle} disabled={retryDisabled} onClick={onRetry}><RefreshIcon />{retryLabel ?? t.t('action.retry')}</button> : null}
        {onOptions ? <button type="button" className="ai-btn ai-btn--primary" disabled={optionsDisabled} onClick={onOptions}><GearIcon />{t.t('action.openSettings')}</button> : null}
    </span>
}
