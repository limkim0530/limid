import type { ProviderSettings, PublicError } from '@limid/contracts'
import type { ProviderModelsResult } from '@limid/contracts/provider-models'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { discoveredModelSlots, type AppendDiscoveredModelsResult } from './append-discovered-models'
import type { useProviderModels } from './use-provider-models'
import { SearchIcon } from '../../ui/icons'

type Discovery = ReturnType<typeof useProviderModels>
type AddSelected = (selected: ReadonlySet<string>, trigger: HTMLButtonElement) => AppendDiscoveredModelsResult['kind']

export function ProviderModelDiscovery({ provider, discovery, onAdd, modelActions, configuredModels }: { provider: ProviderSettings; discovery: Discovery; onAdd: AddSelected; modelActions?: ReactNode; configuredModels?: ReactNode }) {
    const t = useMessages(optionsMessages)
    const trigger = useRef<HTMLButtonElement>(null)
    const cancelledFocus = useRef<{ button: HTMLButtonElement; restore: boolean } | undefined>(undefined)
    useLayoutEffect(() => {
        const focus = cancelledFocus.current
        cancelledFocus.current = undefined
        if (focus?.restore && discovery.current() && discovery.phase === 'cancelled'
            && (document.activeElement === focus.button || document.activeElement === document.body) && trigger.current?.isConnected) trigger.current.focus()
    })
    const errorKey = (error: PublicError): keyof typeof optionsMessages.en => {
        if (error.reason === 'models-list-unavailable') return 'provider.discoveryUnavailable'
        if (error.code === 'AUTH_INVALID') return 'provider.discoveryAuth'
        if (error.code === 'RATE_LIMITED') return 'provider.discoveryRateLimited'
        if (error.code === 'REQUEST_TIMEOUT') return 'provider.discoveryTimeout'
        if (error.reason === 'models-request-invalid') return 'provider.discoveryConnectionInvalid'
        return 'provider.discoveryFailed'
    }
    return <section className="model-discovery ui-group" aria-label={t.t('provider.discoverModels')}>
        <div className="ui-group-head">{configuredModels ? <h3 id="provider-models-heading" className="ui-group-label">{t.t('provider.models')}</h3> : null}<div className="row model-discovery-actions">
            {modelActions}
            <button ref={trigger} type="button" className="quiet small" disabled={discovery.busy} onClick={() => void discovery.start()}><SearchIcon />{t.t('provider.discoverModels')}</button>
            {discovery.busy ? <button type="button" className="small" onClick={event => { cancelledFocus.current = { button: event.currentTarget, restore: document.activeElement === event.currentTarget }; discovery.cancel() }}>{t.t('provider.discoveryCancel')}</button> : null}
        </div></div>
        {configuredModels ? <div className="ui-card">{configuredModels}</div> : null}
        {provider.dialect === 'azure' ? <p className="hint">{t.t('provider.discoveryAzureHint')}</p> : null}
        {discovery.busy ? <p role="status" className="hint">{t.t('provider.discoveryLoading')}</p> : null}
        {discovery.phase === 'cancelled' ? <p role="status" className="hint">{t.t('provider.discoveryCancelled')}</p> : null}
        {discovery.error ? <p className="alert" role="status" data-code={discovery.error.code}>{t.t(errorKey(discovery.error))}</p> : null}
        {discovery.resultView ? <div className="ui-card ui-card-padded"><ModelList key={discovery.generation} provider={provider} result={discovery.resultView} onAdd={onAdd} /></div> : null}
    </section>
}

function ModelList({ provider, result, onAdd }: { provider: ProviderSettings; result: ProviderModelsResult; onAdd: AddSelected }) {
    const t = useMessages(optionsMessages)
    const [query, setQuery] = useState('')
    const [page, setPage] = useState(0)
    const [selected, setSelected] = useState<Set<string>>(() => new Set())
    const [capacityError, setCapacityError] = useState(false)
    const configured = new Set(provider.models.map(model => model.id.trim()))
    const wanted = new Set([...selected].filter(id => !configured.has(id)))
    const slots = discoveredModelSlots(provider)
    const filtered = result.modelIds.filter(id => id.toLowerCase().includes(query.toLowerCase()))
    const pages = Math.max(1, Math.ceil(filtered.length / 50))
    const currentPage = Math.min(page, pages - 1)
    const visible = filtered.slice(currentPage * 50, (currentPage + 1) * 50)
    return <div className="stack">
        <p role="status" className="notice">{t.t('provider.discoveryCount', { count: result.modelIds.length })}</p>
        {result.truncated ? <p className="notice" role="status">{t.t('provider.discoveryTruncated')}</p> : null}
        <p className="hint">{t.t('provider.discoveryProtocolHint')}</p>
        {result.modelIds.length === 0 ? <p role="status">{t.t('provider.discoveryEmpty')}</p> : <>
            <label className="field"><span className="sr-only">{t.t('provider.discoverySearch')}</span><input type="search" maxLength={200} placeholder={t.t('provider.discoverySearch')} value={query} onChange={event => { setQuery(event.target.value.slice(0, 200)); setPage(0) }} /></label>
            {visible.length === 0 ? <p role="status">{t.t('provider.discoveryNoMatches')}</p> : <ul className="model-discovery-list">
                {visible.map(id => <li key={id}><label className="model-discovery-item">
                    <input type="checkbox" checked={!configured.has(id) && selected.has(id)} disabled={configured.has(id) || (!selected.has(id) && wanted.size >= slots)} onChange={event => {
                        const next = new Set(selected)
                        if (event.target.checked) next.add(id); else next.delete(id)
                        setSelected(next); setCapacityError(false)
                    }} />
                    <span className="model-discovery-id">{id}</span>{configured.has(id) ? <span className="badge">{t.t('provider.discoveryConfigured')}</span> : null}
                </label></li>)}
            </ul>}
            {pages > 1 ? <div className="row model-discovery-actions">
                <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t.t('provider.discoveryPrevious')}</button>
                <span>{t.t('provider.discoveryPage', { page: currentPage + 1, pages })}</span>
                <button type="button" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>{t.t('provider.discoveryNext')}</button>
            </div> : null}
            {capacityError || slots === 0 || wanted.size > slots ? <p className="alert" role="status">{t.t('provider.discoveryCapacity')}</p> : null}
            <div className="row model-discovery-actions"><button type="button" className="primary" disabled={wanted.size === 0} onClick={event => {
                const outcome = onAdd(wanted, event.currentTarget)
                if (outcome === 'capacity') setCapacityError(true)
                else { setSelected(new Set()); setCapacityError(false) }
            }}>{t.t('provider.discoveryAdd', { count: wanted.size })}</button><span className="hint">{t.t('provider.discoveryAddHint')}</span></div>
        </>}
    </div>
}
