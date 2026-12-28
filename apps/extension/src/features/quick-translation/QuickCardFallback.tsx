import { useLayoutEffect } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import { quickMessages } from '../../i18n/messages/quick'
import { useMessages } from '../../i18n/react'
import { useCardFrame } from './QuickCardShell'

/** Minimal card shown when the Quick UI fails to render; closing it is always possible. */
export function QuickCardFallback({ onClose }: { onClose: () => void }) {
    const common = useMessages(commonMessages)
    return (
        <div className="ai-card" role="alert" data-status="failed">
            <div className="ai-card__header"><span className="ai-card__title">{common.t('boundary.card')}</span><span className="ai-card__header-actions"><button type="button" className="ai-btn ai-btn--icon" onClick={onClose} aria-label={common.t('action.close')} title={common.t('action.close')}>×</button></span></div>
        </div>
    )
}

/**
 * Placeholder for a content area that failed to render. The title bar above keeps working: the card can
 * still be closed or unpinned, and the next selection mounts a fresh content area.
 */
export function QuickContentFallback() {
    const quick = useMessages(quickMessages)
    const frame = useCardFrame()
    useLayoutEffect(() => { frame.setStatus('failed') }, [frame])
    return <div className="ai-card__body"><p className="ai-card__error" role="alert">{quick.t('card.contentFailed')}</p></div>
}
