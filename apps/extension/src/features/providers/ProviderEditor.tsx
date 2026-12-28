import { isApiKeyMissing, MODEL_IDLE_TIMEOUT_SECONDS, PROTOCOL_DIALECTS, type ProviderDialectId, type ProviderProtocol, type ProviderSettings } from '@limid/contracts'
import { unknownModelCapabilities, type ModelCatalogs } from '@limid/model-capabilities'
import { getDialectPreset, getProtocolPreset, isUnencryptedAddress, PROTOCOL_ORDER } from '@limid/provider-clients/shared'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { CatalogState } from '../catalog/use-catalog'
import { GenerationPreferencesFields } from './GenerationPreferencesFields'
import { ModelCapabilityEditor, toOverride } from './ModelCapabilityEditor'
import { ProviderModelDiscovery } from './ProviderModelDiscovery'
import { UnknownModelNotice } from './UnknownModelNotice'
import type { AppendDiscoveredModelsResult } from './append-discovered-models'
import { applyVendor, matchVendor, VENDOR_PRESETS, type VendorChoice } from './vendor-presets'
import type { useProviderModels } from './use-provider-models'
import { useFieldIssue } from '../settings/field-issue'
import { SettingsRow } from '../settings/SettingsRow'
import { EyeIcon, EyeOffIcon, PlusIcon, TrashIcon } from '../../ui/icons'
import { PageSelect } from '../../ui/page-controls/PageSelect'

/** Names this page fills in itself, in either language; choosing a service may replace them. */
const PAGE_NAMES: ReadonlySet<string> = new Set(Object.values(optionsMessages).flatMap(messages => [messages['providers.new'], ...VENDOR_PRESETS.map(vendor => messages[`vendor.${vendor.id}`])]))

export function ProviderEditor({ provider, catalog, catalogs, onChange, discovery, appendModels, credentialEpoch, connectionTest, shownModel, onModelChange, onCapabilitiesExpanded, disabled = false, scope, canStart }: {
    provider: ProviderSettings; catalog: CatalogState; catalogs: ModelCatalogs; onChange: (provider: ProviderSettings) => void
    discovery: ReturnType<typeof useProviderModels>; appendModels: (selected: ReadonlySet<string>) => AppendDiscoveredModelsResult
    credentialEpoch: number
    connectionTest?: ReactNode
    /** Set by Options to show the model a problem belongs to; the next choice here is free again. */
    shownModel?: { readonly index: number | undefined } | undefined
    /** Position of the model being edited, so the connection test below follows it. */
    onModelChange?: (index: number) => void
    onCapabilitiesExpanded?: (expanded: boolean) => void
    disabled?: boolean
    scope?: unknown
    canStart?: (() => boolean) | undefined
}) {
    const t = useMessages(optionsMessages)
    const [shownEpoch, setShownEpoch] = useState<number>()
    const showKey = shownEpoch === credentialEpoch
    const [modelIndex, setModelIndex] = useState(0)
    const [followed, setFollowed] = useState<typeof shownModel>()
    if (shownModel !== followed) {
        setFollowed(shownModel)
        if (shownModel?.index !== undefined) setModelIndex(shownModel.index)
    }
    const modelInput = useRef<HTMLInputElement>(null)
    const addedFocus = useRef<{ current: () => boolean; index: number; trigger: HTMLButtonElement } | undefined>(undefined)
    const modelList = useRef<HTMLUListElement>(null)
    /** Both row actions can take the pressed button away; keyboard focus then stays on that row. */
    const rowFocus = useRef<{ index: number; trigger: HTMLButtonElement } | undefined>(undefined)
    const modelEditor = useRef<HTMLDivElement>(null)
    /** Both answers to an unknown model take the pressed button away; focus then follows to what they brought. */
    const [refreshedBy, setRefreshedBy] = useState<{ trigger: HTMLButtonElement }>()
    const openCapabilities = useRef(false)
    const model = provider.models[modelIndex] ?? provider.models[0]
    const currentIndex = provider.models[modelIndex] ? modelIndex : 0
    const modelField = `providers.${provider.id}.models.${currentIndex}`
    const nameIssue = useFieldIssue(`providers.${provider.id}.name`), baseUrlIssue = useFieldIssue(`providers.${provider.id}.baseUrl`), modelIdIssue = useFieldIssue(`${modelField}.id`)
    useLayoutEffect(() => {
        const focus = addedFocus.current
        addedFocus.current = undefined
        if (focus?.current() && focus.index === currentIndex && modelInput.current?.isConnected
            && (document.activeElement === focus.trigger || document.activeElement === document.body)) modelInput.current.focus()
        const row = rowFocus.current
        rowFocus.current = undefined
        if (row && (document.activeElement === row.trigger || document.activeElement === document.body)) modelList.current?.querySelectorAll<HTMLButtonElement>('.model-select')[row.index]?.focus({ preventScroll: true })
        const capabilities = openCapabilities.current ? modelEditor.current?.querySelector<HTMLDetailsElement>('.capability-editor') : undefined
        openCapabilities.current = false
        if (capabilities) {
            capabilities.open = true
            capabilities.querySelector('summary')?.focus()
        }
    })
    useLayoutEffect(() => {
        const trigger = refreshedBy?.trigger
        if (!trigger || (document.activeElement !== trigger && document.activeElement !== document.body)) return
        // Still unknown: back to the button, which lost focus while it was disabled.
        const target = trigger.isConnected ? trigger : modelEditor.current?.querySelector<HTMLElement>('.preferences [role="combobox"]')
        target?.focus({ preventScroll: true })
    }, [refreshedBy])
    const preset = getProtocolPreset(provider.protocol)
    const vendor = matchVendor(provider)
    const vendorId: VendorChoice = vendor?.id ?? 'custom'
    const chooseModel = (index: number): void => { setModelIndex(index); onModelChange?.(index) }
    const update = (patch: Partial<ProviderSettings>): void => onChange({ ...provider, ...patch })
    const updateModel = (patch: Partial<NonNullable<typeof model>>): void => {
        if (!model) return
        const models = provider.models.map((item, index) => index === currentIndex ? { ...item, ...patch } : item)
        update({ models, defaultModelId: provider.defaultModelId === model.id && patch.id !== undefined ? patch.id : provider.defaultModelId })
    }
    const keepRowFocus = (index: number, trigger: HTMLButtonElement): void => { if (document.activeElement === trigger) rowFocus.current = { index, trigger } }
    const removeModel = (index: number, trigger: HTMLButtonElement): void => {
        const models = provider.models.filter((_item, position) => position !== index)
        keepRowFocus(Math.min(index, models.length - 1), trigger)
        update({ models, defaultModelId: provider.defaultModelId === provider.models[index]?.id ? models[0]?.id ?? '' : provider.defaultModelId })
        // Removing another row keeps the model being edited, whose position may have moved up.
        chooseModel(index === currentIndex ? 0 : index < currentIndex ? currentIndex - 1 : currentIndex)
    }
    /**
     * Keep a user-typed URL; replace an empty one or the previous preset default. A compatible service's
     * preset address stays with the compatible endpoints, which any protocol may have.
     */
    const baseUrlFor = (protocol: ProviderProtocol, dialect: ProviderDialectId): string => {
        const oldDefault = getDialectPreset(provider.protocol, provider.dialect).defaultBaseUrl
        const presetAddress = vendor !== undefined && !vendor.ownAddress && !dialect.startsWith('custom')
        return !provider.baseUrl || provider.baseUrl === oldDefault || presetAddress ? getDialectPreset(protocol, dialect).defaultBaseUrl : provider.baseUrl
    }
    /** Protocol labels are product names and stay as the preset gives them; dialect labels and key hints are localized. */
    const dialectLabel = (protocol: ProviderProtocol, dialect: ProviderDialectId): string => {
        const key = `dialect.${protocol}.${dialect}`
        return t.has(key) ? t.t(key) : getDialectPreset(protocol, dialect).label
    }
    const dialectHint = `dialectHint.${provider.protocol}.${provider.dialect}`
    const customizeUnknown = (): void => {
        openCapabilities.current = true
        updateModel({ capabilities: toOverride(unknownModelCapabilities(provider.protocol)) })
    }
    return (
        <>
            <section className="ui-group" aria-labelledby="provider-connection-heading">
                <div className="ui-group-head">
                    <h3 id="provider-connection-heading" className="ui-group-label">{t.t('provider.connection')}</h3>
                </div>
                <div className="ui-card ui-card-padded stack provider-connection-card">
                    <div className="provider-connection-grid">
                        <div className="field">
                            <label htmlFor="provider-vendor">{t.t('provider.vendor')}</label>
                            <PageSelect id="provider-vendor" label={t.t('provider.vendor')} describedBy="provider-vendor-hint" value={vendorId}
                                disabled={disabled} scope={[scope, provider.id]} canStart={canStart}
                                onChange={(value) => {
                                    const choice = value as VendorChoice
                                    onChange(applyVendor(provider, choice, { name: t.t(choice === 'custom' ? 'providers.new' : `vendor.${choice}`), replaceable: PAGE_NAMES }))
                                }}
                                options={[...VENDOR_PRESETS.map(item => ({ value: item.id, label: t.t(`vendor.${item.id}`) })), { value: 'custom', label: t.t('vendor.custom') }]} />
                            <p id="provider-vendor-hint" className="hint">{t.t('provider.vendorHint')}</p>
                        </div>
                        <div className="field">
                            <label htmlFor="provider-name">{t.t('provider.name')}</label>
                            <input id="provider-name" data-settings-item-name {...nameIssue.mark} aria-describedby={nameIssue.noteId} value={provider.name} maxLength={100} onChange={(event) => update({ name: event.target.value })} />
                            {nameIssue.note}
                            <p className="hint">{t.t('provider.nameHint')}</p>
                        </div>
                        <div className="field">
                            <label htmlFor="provider-protocol">{t.t('provider.protocol')}</label>
                            <PageSelect id="provider-protocol" label={t.t('provider.protocol')} describedBy="provider-protocol-hint" value={provider.protocol}
                                disabled={disabled} scope={[scope, provider.id]} canStart={canStart}
                                onChange={(value) => {
                                    const protocol = value as ProviderProtocol
                                    const dialect: ProviderDialectId = PROTOCOL_DIALECTS[protocol].includes(provider.dialect) ? provider.dialect : 'standard'
                                    update({ protocol, dialect, baseUrl: baseUrlFor(protocol, dialect) })
                                }}
                                options={PROTOCOL_ORDER.map((protocol) => ({ value: protocol, label: getProtocolPreset(protocol).label }))} />
                            <p id="provider-protocol-hint" className="hint">{t.t(`protocolHint.${provider.protocol}`)}</p>
                        </div>
                        <div className="field">
                            <label htmlFor="provider-dialect">{t.t('provider.endpoint')}</label>
                            <PageSelect id="provider-dialect" label={t.t('provider.endpoint')} describedBy="provider-dialect-hint" value={provider.dialect}
                                disabled={disabled} scope={[scope, provider.id, provider.protocol]} canStart={canStart}
                                onChange={(selectedValue) => {
                                    const dialect = selectedValue as ProviderDialectId
                                    update({ dialect, baseUrl: baseUrlFor(provider.protocol, dialect) })
                                }}
                                options={preset.dialects.map(dialect => ({ value: dialect.id, label: dialectLabel(provider.protocol, dialect.id) }))} />
                            <p id="provider-dialect-hint" className="hint">{t.has(dialectHint) ? t.t(dialectHint) : null}</p>
                        </div>
                        <div className="field provider-field-full">
                            <label htmlFor="provider-base-url">{t.t('provider.baseUrl')}</label>
                            <input id="provider-base-url" type="url" {...baseUrlIssue.mark} aria-describedby={baseUrlIssue.noteId} value={provider.baseUrl} placeholder={provider.dialect === 'azure' ? 'https://your-resource.openai.azure.com/openai/v1' : preset.placeholderBaseUrl} onChange={(event) => update({ baseUrl: event.target.value })} />
                            {baseUrlIssue.note}
                        </div>
                        {isUnencryptedAddress(provider.baseUrl) ? <p className="notice provider-field-full" role="note">{t.t('provider.plainHttpWarning')}</p> : null}
                        <div className="field provider-field-full">
                            <label htmlFor="provider-api-key">{t.t('provider.apiKey')}</label>
                            <div className="input-action">
                                <input id="provider-api-key" type={showKey ? 'text' : 'password'} autoComplete="off" value={provider.apiKey} onChange={(event) => update({ apiKey: event.target.value })} />
                                <button type="button" className="icon-button" aria-label={t.t(showKey ? 'provider.hideKey' : 'provider.showKey')} onClick={() => setShownEpoch(showKey ? undefined : credentialEpoch)}>{showKey ? <EyeOffIcon /> : <EyeIcon />}</button>
                            </div>
                            <p className="hint">{t.t('provider.keyStorageHint')}</p>
                            <p className="hint">{t.t(`keyHint.${vendorId}`)}</p>
                        </div>
                        {isApiKeyMissing(provider) ? <p className="notice provider-field-full" role="note">{t.t('provider.keyMissing')}</p> : null}
                    </div>
                </div>
            </section>
            <section className="stack provider-models-group" aria-labelledby="provider-models-heading">
                <ProviderModelDiscovery provider={provider} discovery={discovery} modelActions={<button type="button" className="quiet small" onClick={event => {
                    update({ models: [...provider.models, { id: '', generationPreferences: { reasoning: { mode: 'provider-default' } } }] })
                    addedFocus.current = { current: () => true, index: provider.models.length, trigger: event.currentTarget }
                    chooseModel(provider.models.length)
                }} disabled={provider.models.length >= 50}><PlusIcon />{t.t('provider.addModel')}</button>} configuredModels={
                    <ul className="model-list" ref={modelList} aria-label={t.t('provider.configuredModels')}>{provider.models.map((item, index) => {
                        const name = item.id || t.t('provider.newModel'), isDefault = item.id === provider.defaultModelId, removeLabel = t.t('provider.removeModel', { model: name })
                        return <li key={index}><div className="model-row">
                            <button type="button" className="model-select" aria-pressed={index === currentIndex} onClick={() => chooseModel(index)}><span>{name}</span>{isDefault ? <span className="badge">{t.t('provider.defaultSuffix')}</span> : null}</button>
                            {isDefault ? null : <button type="button" className="quiet small" disabled={!item.id} aria-label={t.t('provider.useAsDefaultLabel', { model: name })} onClick={event => { keepRowFocus(index, event.currentTarget); update({ defaultModelId: item.id }); chooseModel(index) }}>{t.t('provider.useAsDefault')}</button>}
                            <button type="button" className="icon-button" disabled={provider.models.length <= 1} aria-label={removeLabel} title={removeLabel} onClick={event => removeModel(index, event.currentTarget)}><TrashIcon /></button>
                        </div></li>
                    })}</ul>
                } onAdd={(selected, trigger) => {
                    const result = appendModels(selected)
                    if (result.kind === 'added') {
                        addedFocus.current = { current: discovery.current, index: result.firstAddedIndex, trigger }
                        chooseModel(result.firstAddedIndex)
                    }
                    return result.kind
                }} />
                {model ? <div className="ui-group model-editor" ref={modelEditor}>
                    <h3 className="ui-group-label">{t.t('provider.modelConfig')}</h3>
                    <div className="ui-card">
                        <SettingsRow label={t.t('provider.modelId')} htmlFor="provider-model-id" wide><input id="provider-model-id" ref={modelInput} {...modelIdIssue.mark} aria-describedby={modelIdIssue.noteId} value={model.id} maxLength={200} placeholder={vendor?.exampleModel ? t.t('provider.modelPlaceholder', { example: preset.placeholderModel }) : t.t('provider.modelPlaceholderPlain')} onChange={(event) => updateModel({ id: event.target.value })} />{modelIdIssue.note}</SettingsRow>
                        <GenerationPreferencesFields issueField={`${modelField}.generationPreferences`} disabled={disabled} scope={[scope, provider.id, currentIndex]} canStart={canStart} layout="rows" unknownNotice={model.id.trim() && catalog.loaded
                            ? <UnknownModelNotice catalog={catalog} disabled={disabled} canStart={canStart} onRefresh={trigger => { void catalog.refresh().then(() => setRefreshedBy({ trigger })) }} onCustomize={customizeUnknown} /> : null} protocol={provider.protocol} modelId={model.id} override={model.capabilities} catalogs={catalogs} value={model.generationPreferences} onChange={(generationPreferences) => updateModel({ generationPreferences })} />
                        <SettingsRow label={t.t('provider.idleTimeout')} hint={t.t('provider.idleTimeoutHint')} htmlFor="provider-idle-timeout" wide>
                            <PageSelect id="provider-idle-timeout" label={t.t('provider.idleTimeout')} value={String(model.idleTimeoutSeconds ?? '')}
                                disabled={disabled} scope={[scope, provider.id, currentIndex]} canStart={canStart}
                                onChange={(value) => {
                                    const idleTimeoutSeconds = MODEL_IDLE_TIMEOUT_SECONDS.find((seconds) => String(seconds) === value)
                                    const { idleTimeoutSeconds: _dropped, ...rest } = model
                                    update({ models: provider.models.map((item, index) => index === currentIndex ? (idleTimeoutSeconds ? { ...rest, idleTimeoutSeconds } : rest) : item) })
                                }}
                                options={[{ value: '', label: t.t('provider.idleTimeoutDefault') }, ...MODEL_IDLE_TIMEOUT_SECONDS.map((seconds) => ({ value: String(seconds), label: t.t('provider.idleTimeoutMinutes', { minutes: seconds / 60 }) }))]} />
                        </SettingsRow>
                        <div className="capability-editor-row">
                            <ModelCapabilityEditor issueField={`${modelField}.capabilities`} disabled={disabled} scope={[scope, provider.id, currentIndex]} canStart={canStart} onExpandedChange={onCapabilitiesExpanded} protocol={provider.protocol} modelId={model.id} catalogs={catalogs} value={model.capabilities} onChange={(capabilities) => {
                                const { capabilities: _dropped, ...rest } = model
                                const models = provider.models.map((item, index) => index === currentIndex ? (capabilities ? { ...rest, capabilities } : rest) : item)
                                update({ models })
                            }} />
                        </div>
                    </div>
                </div> : null}
            </section>
            {connectionTest}
        </>
    )
}
