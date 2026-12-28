import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { RefreshIcon } from '../../ui/icons'
import type { CatalogState } from '../catalog/use-catalog'

/**
 * Shown while no catalog knows the model. The "Model catalog" card owns the
 * announcements of a refresh, so this one only changes its wording.
 */
export function UnknownModelNotice({ catalog, disabled, canStart, onRefresh, onCustomize }: {
    catalog: CatalogState
    disabled: boolean
    canStart?: (() => boolean) | undefined
    onRefresh: (trigger: HTMLButtonElement) => void
    onCustomize: () => void
}) {
    const t = useMessages(optionsMessages)
    const text = catalog.failure !== undefined ? 'unknownModel.failed'
        : catalog.notice === 'catalog.updated' || catalog.notice === 'catalog.unchanged' ? 'unknownModel.stillUnknown' : 'unknownModel.text'
    const start = (run: () => void): void => { if (canStart?.() !== false) run() }
    return (
        <div className="notice unknown-model">
            <p>{t.t(text)}</p>
            <div className="row">
                <button type="button" className="small" disabled={disabled || catalog.busy} onClick={event => { const trigger = event.currentTarget; start(() => onRefresh(trigger)) }}><RefreshIcon />{t.t(catalog.busy ? 'unknownModel.refreshing' : 'unknownModel.refresh')}</button>
                <button type="button" className="small" disabled={disabled} onClick={() => start(onCustomize)}>{t.t('unknownModel.customize')}</button>
            </div>
        </div>
    )
}
