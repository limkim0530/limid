import { PageSelect } from '../../ui/page-controls/PageSelect'
import type { ActionSettings, OutputRenderingFormat, ProviderSettings } from '@limid/contracts'
import type { ModelCatalogs } from '@limid/model-capabilities'
import { displayActionName } from '../../i18n/action-names'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { GenerationPreferencesFields } from '../providers/GenerationPreferencesFields'
import { useFieldIssue } from '../settings/field-issue'
import { SettingsRow } from '../settings/SettingsRow'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { PlusIcon, TrashIcon } from '../../ui/icons'

const MAX_OVERRIDES = 200

export function ActionEditor({ action, providers, catalogs, onChange, disabled = false, scope, canStart }: { disabled?: boolean; scope?: unknown; canStart?: (() => boolean) | undefined; action: ActionSettings; providers: ProviderSettings[]; catalogs: ModelCatalogs; onChange: (action: ActionSettings) => void }) {
    const t = useMessages(optionsMessages)
    const nameIssue = useFieldIssue(`actions.${action.id}.name`), systemIssue = useFieldIssue(`actions.${action.id}.systemTemplate`), userIssue = useFieldIssue(`actions.${action.id}.userTemplate`)
    const update = (patch: Partial<ActionSettings>): void => onChange({ ...action, ...patch })
    const pairs = providers.flatMap(provider => provider.models.map(model => ({ provider, model, key: JSON.stringify([provider.id, model.id]) })))
    const nextPair = pairs.find(({ provider, model }) => !action.overrides.some(override => override.providerId === provider.id && override.modelId === model.id))
    const atCapacity = action.overrides.length >= MAX_OVERRIDES
    return (
        <>
            <section className="ui-group" aria-labelledby="action-format-heading">
                <h3 id="action-format-heading" className="ui-group-label">{t.t('action.details')}</h3>
                <div className="ui-card">
                    <SettingsRow label={t.t('action.name')} hint={t.t(action.kind === 'custom' ? 'action.nameHint' : 'action.builtinNameHint')} htmlFor="action-name" wide><input id="action-name" data-settings-item-name {...nameIssue.mark} aria-describedby={nameIssue.noteId} value={displayActionName(action, t.locale)} maxLength={100} disabled={disabled || action.kind !== 'custom'} onChange={action.kind === 'custom' ? (event) => update({ name: event.target.value }) : undefined} />{nameIssue.note}</SettingsRow>
                    <SettingsRow label={t.t('action.outputRenderingFormat')} hint={t.t('action.formatHint')}>
                        <SegmentedControl<OutputRenderingFormat> name={`action-format-${action.id}`} label={t.t('action.outputRenderingFormat')} value={action.outputRenderingFormat}
                            options={[{ value: 'inherit', label: t.t('action.format.inherit') }, { value: 'text', label: t.t('action.format.text') }, { value: 'markdown', label: t.t('action.format.markdown') }]}
                            onChange={outputRenderingFormat => update({ outputRenderingFormat })} />
                    </SettingsRow>
                </div>
            </section>
            <section className="ui-group" aria-labelledby="action-templates-heading">
                <h3 id="action-templates-heading" className="ui-group-label">{t.t('action.templates')}</h3>
                <div className="ui-card ui-card-padded stack">
                    {action.kind === 'custom' ? <>
                        <p className="hint">{t.t('action.placeholders')}</p>
                        <label className="field">{t.t('action.systemTemplate')}<textarea {...systemIssue.mark} aria-describedby={systemIssue.noteId} className="text-editor" aria-label={t.t('action.systemTemplate')} rows={3} maxLength={12000} value={action.systemTemplate ?? ''} onChange={(event) => update({ systemTemplate: event.target.value })} />{systemIssue.note}</label>
                        <label className="field">{t.t('action.userTemplate')}<textarea {...userIssue.mark} aria-describedby={userIssue.noteId} className="long-text-editor" aria-label={t.t('action.userTemplate')} rows={5} maxLength={12000} value={action.userTemplate ?? ''} onChange={(event) => update({ userTemplate: event.target.value })} />{userIssue.note}</label>
                    </> : <p className="hint">{t.t('action.builtinHint', { kind: displayActionName(action, t.locale) })}</p>}
                </div>
            </section>
            <section className="ui-group" aria-labelledby="action-overrides-heading">
                <div className="ui-group-head"><h3 id="action-overrides-heading" className="ui-group-label">{t.t('action.overrides')}</h3><button type="button" className="quiet small" disabled={atCapacity || !nextPair} onClick={() => {
                    if (nextPair && !atCapacity) update({ overrides: [...action.overrides, { providerId: nextPair.provider.id, modelId: nextPair.model.id, generationPreferences: structuredClone(nextPair.model.generationPreferences) }] })
                }}><PlusIcon />{t.t('action.addOverride')}</button></div>
                <div className="ui-card ui-card-padded stack">
                    <p className="hint">{t.t('action.overrideHint')}</p>
                    {atCapacity ? <p className="hint" role="status">{t.t('action.overrideCapacity', { count: MAX_OVERRIDES })}</p> : null}
                    {!atCapacity && !nextPair && pairs.length ? <p className="hint">{t.t('action.overridesComplete')}</p> : null}
                    {!pairs.length ? <p className="hint">{t.t('action.overrideNoModels')}</p> : null}
                    {action.overrides.length === 0 ? <p className="empty-inline">{t.t('action.noOverrides')}</p> : null}
                    {action.overrides.map((override, index) => <div className="flat-editor stack" key={index}>
                        <label className="field">{t.t('action.providerAndModel')}<PageSelect label={t.t('action.providerAndModel')} value={JSON.stringify([override.providerId, override.modelId])}
                            disabled={disabled} scope={[scope, action.id, index, override.providerId, override.modelId]} canStart={canStart}
                            onChange={(selectedValue) => {
                                const pair = pairs.find(({ key }) => key === selectedValue)
                                if (pair) update({ overrides: action.overrides.map((item, position) => position === index ? { providerId: pair.provider.id, modelId: pair.model.id, generationPreferences: item.generationPreferences } : item) })
                            }}
                            options={pairs.map(({ provider, model, key }) => ({ value: key, label: `${provider.name} / ${model.id}` }))} /></label>
                        <GenerationPreferencesFields issueField={`actions.${action.id}.overrides.${index}.generationPreferences`} disabled={disabled} scope={[scope, action.id, index, override.providerId, override.modelId]} canStart={canStart} protocol={providers.find((provider) => provider.id === override.providerId)?.protocol ?? 'openai-chat'} modelId={override.modelId} override={providers.find((provider) => provider.id === override.providerId)?.models.find((model) => model.id === override.modelId)?.capabilities} catalogs={catalogs} value={override.generationPreferences} onChange={(generationPreferences) => update({ overrides: action.overrides.map((item, position) => position === index ? { ...item, generationPreferences } : item) })} />
                        <button type="button" className="quiet danger align-start" onClick={() => update({ overrides: action.overrides.filter((_item, position) => position !== index) })}><TrashIcon />{t.t('action.removeOverride')}</button>
                    </div>)}
                </div>
            </section>
        </>
    )
}
