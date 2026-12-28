import type { RemoteCatalogSnapshot } from '@limid/contracts'
import { failureText } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { CatalogState } from './use-catalog'
import { RefreshIcon } from '../../ui/icons'

/**
 * "Model catalog" card on the Providers page: the packaged catalog's version,
 * the remote catalog status, Refresh and Clear.
 */
export function CatalogSection({ catalog, packaged, canStart = () => true }: { catalog: CatalogState; packaged: RemoteCatalogSnapshot | undefined; canStart?: () => boolean }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const remote = catalog.snapshot
    return (
        <section className="ui-group catalog-section" aria-labelledby="catalog-heading">
            <div className="ui-group-head"><h3 id="catalog-heading" className="ui-group-label">{t.t('catalog.title')}</h3><div className="row">
                <button type="button" className="quiet small" disabled={!catalog.loaded || catalog.busy || !canStart()} onClick={() => { if (canStart()) void catalog.refresh() }}><RefreshIcon />{catalog.busy ? t.t('catalog.refreshing') : t.t('catalog.refresh')}</button>
                {remote ? <button type="button" className="quiet small" disabled={!catalog.loaded || catalog.busy || !canStart()} onClick={() => { if (canStart()) void catalog.clear() }}>{t.t('catalog.clear')}</button> : null}
            </div></div>
            <div className="ui-card ui-card-padded stack">
                <p className="hint">{packaged ? t.t('catalog.builtin', { version: packaged.catalog.catalogVersion }) : t.t('catalog.builtinFailed')}</p>
                <p className="hint" data-catalog-state={remote ? 'fetched' : 'empty'}>
                    {remote
                        ? t.t('catalog.remote', { date: remote.catalog.catalogVersion, count: remote.catalog.entries.length })
                        : catalog.loaded ? t.t('catalog.remoteNone') : t.t('catalog.remoteLoading')}
                </p>
                <p className="hint">{t.t('catalog.hint')}</p>
                {catalog.notice ? <p className="notice" role="status">{t.t(catalog.notice)}</p> : null}
                {catalog.failure !== undefined ? <p className="alert" role="alert">{failureText(catalog.failure, common, t.t('catalog.failed'))}</p> : null}
            </div>
        </section>
    )
}
