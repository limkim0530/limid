import { PageSelect } from '../../ui/page-controls/PageSelect'
import type { GenerationPreferences, ModelCapabilityOverride, ProviderProtocol, ReasoningSelection } from '@limid/contracts'
import { resolveCapabilities, validatePreferences, type ModelCatalogs, type PreferenceWarning } from '@limid/model-capabilities'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { warningText } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { useFieldIssue } from '../settings/field-issue'

export function GenerationPreferencesFields({ protocol, modelId, override, catalogs, value, onChange, layout = 'fields', issueField, unknownNotice, disabled = false, scope, canStart }: {
    /** The provider's protocol selects the capability catalog. */
    protocol: ProviderProtocol
    modelId: string
    /** The model's own capability profile, if customized; controls re-render as soon as it changes. */
    override?: ModelCapabilityOverride | undefined
    catalogs: ModelCatalogs
    value: GenerationPreferences
    onChange: (value: GenerationPreferences) => void
    layout?: 'fields' | 'rows'
    /** Field name of these preferences in the draft, for the marks of a failed Save. */
    issueField?: string
    /** Replaces the plain line shown for a model no catalog knows; `null` shows nothing. */
    unknownNotice?: ReactNode
    disabled?: boolean
    scope?: unknown
    canStart?: (() => boolean) | undefined
}) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const issueOf = (name: string): string | undefined => issueField === undefined ? undefined : `${issueField}.${name}`
    const budget = useFieldIssue(issueOf('reasoning.tokens')), temperature = useFieldIssue(issueOf('temperature')), maxOutputTokens = useFieldIssue(issueOf('maxOutputTokens'))
    const resolved = useMemo(() => resolveCapabilities({ protocol, modelId, override, catalogs }), [protocol, modelId, override, catalogs])
    const validated = validatePreferences(value, resolved.capabilities)
    // The packaged catalog never changes while the page is open; the fetch time tells the user's own downloads apart.
    const profileKey = `${protocol}\n${modelId}\n${JSON.stringify(override ?? null)}\n${catalogs.refreshed?.fetchedAt ?? ''}`
    const previousModel = useRef(profileKey)
    // Warnings are kept, not their text, so a language change re-translates them.
    const [notice, setNotice] = useState<PreferenceWarning[]>([])
    useEffect(() => {
        if (previousModel.current === profileKey) return
        previousModel.current = profileKey
        const result = validatePreferences(value, resolved.capabilities)
        if (result.changed) {
            setNotice(result.warnings)
            onChange(result.effective)
        }
    }, [profileKey, value, onChange, resolved])

    const reasoning = resolved.capabilities.reasoning
    const options = [{ value: 'provider-default', label: t.t('preferences.providerDefault') }]
    if (reasoning.kind !== 'unsupported') {
        if (reasoning.canDisable) options.push({ value: 'disabled', label: t.t('preferences.off') })
        if (reasoning.kind === 'effort') {
            for (const effort of reasoning.values) {
                if (effort !== 'none' || !reasoning.canDisable) options.push({ value: `effort:${effort}`, label: effort })
            }
        } else if (reasoning.kind === 'budget') options.push({ value: 'budget', label: t.t('preferences.tokenBudget') })
        else options.push({ value: 'enabled', label: t.t('preferences.on') })
    }
    const current = value.reasoning.mode === 'effort' ? `effort:${value.reasoning.value}` : value.reasoning.mode
    const updateReasoning = (key: string): void => {
        let selection: ReasoningSelection = { mode: 'provider-default' }
        if (key === 'disabled' || key === 'enabled') selection = { mode: key }
        else if (key.startsWith('effort:')) selection = { mode: 'effort', value: key.slice(7) }
        else if (key === 'budget' && reasoning.kind === 'budget') selection = { mode: 'budget', tokens: reasoning.minTokens }
        setNotice([])
        onChange({ ...value, reasoning: selection })
    }
    const updateNumber = (field: 'temperature' | 'maxOutputTokens', input: string): void => {
        const next = { ...value }
        if (input === '') {
            if (field === 'temperature') delete next.temperature
            else delete next.maxOutputTokens
        }
        else next[field] = Number(input)
        setNotice([])
        onChange(next)
    }
    const shownWarnings = notice.length ? notice : validated.warnings
    return (
        <div className={layout === 'rows' ? 'preferences preferences-rows' : 'preferences'}>
            {resolved.isUnknownModel ? unknownNotice === undefined ? <p className="notice">{t.t('preferences.unknown')}</p> : unknownNotice : null}
            <div className="form-grid">
                <label className="field"><span>{t.t('preferences.reasoning')}</span>
                    <PageSelect label={t.t('preferences.reasoning')} value={current} placeholder={t.t('preferences.providerDefault')}
                        disabled={disabled} scope={[scope, profileKey]} canStart={canStart}
                        onChange={updateReasoning} options={options} />
                </label>
                {reasoning.kind === 'budget' && value.reasoning.mode === 'budget' ? <label className="field"><span>{t.t('preferences.budgetTokens')}</span>
                    <input type="number" {...budget.mark} min={reasoning.minTokens} max={reasoning.maxTokens} value={value.reasoning.tokens} onChange={(event) => onChange({ ...value, reasoning: { mode: 'budget', tokens: Number(event.target.value) } })} />
                </label> : null}
                {resolved.capabilities.temperature.supported ? <label className="field"><span>{t.t('preferences.temperature')}</span>
                    <input type="number" step="0.1" {...temperature.mark} min={resolved.capabilities.temperature.min} max={resolved.capabilities.temperature.max} placeholder={t.t('preferences.providerDefault')} value={value.temperature ?? ''} onChange={(event) => updateNumber('temperature', event.target.value)} />
                </label> : null}
                {resolved.capabilities.maxOutputTokens ? <label className="field"><span>{t.t('preferences.maxOutputTokens')}</span>
                    <input type="number" {...maxOutputTokens.mark} min={resolved.capabilities.maxOutputTokens.min} max={resolved.capabilities.maxOutputTokens.max} placeholder={t.t('preferences.providerDefault')} value={value.maxOutputTokens ?? ''} onChange={(event) => updateNumber('maxOutputTokens', event.target.value)} />
                </label> : null}
            </div>
            {shownWarnings.length ? <p className="notice" role="status">{shownWarnings.map((warning) => warningText(warning, common)).join(' ')}</p> : null}
        </div>
    )
}
