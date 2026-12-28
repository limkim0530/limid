import type { RefObject } from 'react'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { BackIcon, ForwardIcon } from '../../ui/icons'

export function WorkbenchNavigation({ area, canBack, canForward, disabled, onNavigate }: {
    area: RefObject<HTMLElement | null>
    canBack: boolean
    canForward: boolean
    disabled: boolean
    onNavigate: (direction: -1 | 1) => boolean
}) {
    const t = useMessages(sidepanelMessages)
    const navigate = (direction: -1 | 1): void => { if (onNavigate(direction)) area.current?.focus() }
    return <nav ref={area} className="workbench-navigation row" tabIndex={-1} aria-label={t.t('session.label')}>
        <button type="button" className="quiet icon-button" disabled={disabled || !canBack} aria-label={t.t('session.back')} aria-keyshortcuts="Control+[ Meta+[" title={t.t('session.backHint')} onClick={() => navigate(-1)}><BackIcon /></button>
        <button type="button" className="quiet icon-button" disabled={disabled || !canForward} aria-label={t.t('session.forward')} aria-keyshortcuts="Control+] Meta+]" title={t.t('session.forwardHint')} onClick={() => navigate(1)}><ForwardIcon /></button>
    </nav>
}
