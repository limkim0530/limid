import { PageSelect } from '../../ui/page-controls/PageSelect'
import { modelCapabilityOverrideSchema, PARAMETER_STYLE_KINDS, PROTOCOL_PARAMETER_STYLES, type ModelCapabilitiesV1, type ModelCapabilityOverride, type ParameterStyle, type ProviderProtocol, type ReasoningCapability, type ReasoningKind, type TemperatureCapability } from '@limid/contracts'
import { resolveCapabilities, type ModelCatalogs } from '@limid/model-capabilities'
import { useMemo, useState } from 'react'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { ChevronRightIcon, RefreshIcon } from '../../ui/icons'

/**
 * Per-model capability profile editor. The user starts from the resolved
 * profile (built-in or unknown) and may only pick a `parameterStyle` the
 * provider's protocol implements plus ranges, ladders and switches. Nothing
 * here names a wire field; the compilers own that.
 */
export function ModelCapabilityEditor({ protocol, modelId, catalogs, value, onChange, onExpandedChange, issueField, disabled = false, scope, canStart }: {
    protocol: ProviderProtocol
    modelId: string
    /** "Customize" starts from the profile either of them has. */
    catalogs: ModelCatalogs
    value: ModelCapabilityOverride | undefined
    onChange: (value: ModelCapabilityOverride | undefined) => void
    onExpandedChange?: ((expanded: boolean) => void) | undefined
    /** Field name of the profile in the draft; a problem with it is shown by opening this editor. */
    issueField?: string
    disabled?: boolean
    scope?: unknown
    canStart?: (() => boolean) | undefined
}) {
    const t = useMessages(optionsMessages)
    const resolved = useMemo(() => resolveCapabilities({ protocol, modelId, override: value, catalogs }), [protocol, modelId, value, catalogs])
    const summary = resolved.source.kind === 'user-override'
        ? t.t('capabilities.summary.custom')
        : resolved.source.kind === 'builtin'
            ? resolved.source.catalogVersion === undefined ? t.t('capabilities.summary.builtinUndated') : t.t('capabilities.summary.builtin', { version: resolved.source.catalogVersion })
            : resolved.source.kind === 'remote'
                ? t.t('capabilities.summary.remote', { date: resolved.source.catalogVersion })
                : t.t('capabilities.summary.unknown')
    return (
        <details className="capability-editor" onToggle={event => { if (event.currentTarget.isConnected) onExpandedChange?.(event.currentTarget.open) }}>
            <summary data-settings-field={issueField}><ChevronRightIcon />{summary}</summary>
            {value
                ? <ProfileFields disabled={disabled} scope={[scope, protocol, modelId]} canStart={canStart} protocol={protocol} value={value} onChange={onChange} onReset={() => onChange(undefined)} />
                : <div className="stack details-body">
                    <p className="hint">{t.t('capabilities.hint')}</p>
                    <button type="button" className="align-start" onClick={() => onChange(toOverride(resolved.capabilities))}>{t.t('capabilities.customize')}</button>
                </div>}
        </details>
    )
}

/** The editable part of a resolved profile; catalog-only fields are dropped. */
export function toOverride(capabilities: ModelCapabilitiesV1): ModelCapabilityOverride {
    return {
        reasoning: structuredClone(capabilities.reasoning),
        temperature: structuredClone(capabilities.temperature),
        ...(capabilities.maxOutputTokens ? { maxOutputTokens: { ...capabilities.maxOutputTokens } } : {}),
        ...(capabilities.constraints ? { constraints: capabilities.constraints.map((constraint) => ({ ...constraint })) } : {}),
        parameterStyle: capabilities.parameterStyle,
    }
}

/** Reasoning kind a style starts with: the single kind it expresses, the switch for Qwen, nothing for `none`. */
function preferredKind(style: ParameterStyle): ReasoningKind {
    const kinds = PARAMETER_STYLE_KINDS[style]
    if (kinds.length === 1) return kinds[0] ?? 'unsupported'
    return kinds.includes('toggle') && style !== 'none' ? 'toggle' : 'unsupported'
}

function defaultReasoning(kind: ReasoningKind): ReasoningCapability {
    switch (kind) {
        case 'effort': return { kind, values: ['low', 'medium', 'high'], defaultValue: 'medium', canDisable: false }
        case 'budget': return { kind, minTokens: 1024, maxTokens: 32_000, canDisable: true }
        case 'toggle': return { kind, canDisable: true }
        default: return { kind: 'unsupported' }
    }
}

/** Issue sub-code for the notice: the refine reasons, or the array minimum on the effort ladder. */
function issueReasons(value: ModelCapabilityOverride): string[] {
    const result = modelCapabilityOverrideSchema.safeParse(value)
    if (result.success) return []
    const reasons = result.error.issues.map((issue) => {
        const reason = (issue as { params?: { reason?: unknown } }).params?.reason
        if (typeof reason === 'string') return reason
        if (issue.path[0] === 'reasoning' && issue.path[1] === 'values') return 'capability-values-empty'
        return 'settings-invalid'
    })
    return [...new Set(reasons)]
}

function ProfileFields({ protocol, value, onChange, onReset, disabled, scope, canStart }: {
    disabled: boolean
    scope: unknown
    canStart: (() => boolean) | undefined
    protocol: ProviderProtocol
    value: ModelCapabilityOverride
    onChange: (value: ModelCapabilityOverride) => void
    onReset: () => void
}) {
    const t = useMessages(optionsMessages)
    const styles = PROTOCOL_PARAMETER_STYLES[protocol]
    const kinds = PARAMETER_STYLE_KINDS[value.parameterStyle]
    const kindOptions: ReasoningKind[] = ['unsupported', ...kinds.filter((kind) => kind !== 'unsupported')]
    const reasoning = value.reasoning
    const update = (patch: Partial<ModelCapabilityOverride>): void => onChange({ ...value, ...patch })
    const number = (input: string): number => (input === '' ? 0 : Number(input))
    const optionalNumber = (input: string): number | undefined => (input === '' ? undefined : Number(input))
    const setStyle = (parameterStyle: ParameterStyle): void => {
        const allowed = PARAMETER_STYLE_KINDS[parameterStyle]
        const keep = reasoning.kind === 'unsupported' ? parameterStyle === 'none' : allowed.includes(reasoning.kind)
        update({ parameterStyle, reasoning: keep ? reasoning : defaultReasoning(preferredKind(parameterStyle)) })
    }
    const constrained = (value.constraints ?? []).some((constraint) => constraint.when === 'reasoning-enabled' && constraint.disable === 'temperature')
    const reasons = issueReasons(value)
    return (
        <div className="stack details-body">
            <div className="form-grid">
                <label className="field">{t.t('capabilities.style')}
                    <PageSelect label={t.t('capabilities.style')} value={value.parameterStyle}
                        disabled={disabled} scope={scope} canStart={canStart}
                        onChange={(selectedValue) => setStyle(selectedValue as ParameterStyle)}
                        options={styles.map(style => ({ value: style, label: t.t(`capabilities.style.${style}`) }))} />
                </label>
                {kinds.length > 1 ? <label className="field">{t.t('capabilities.kind')}
                    <PageSelect label={t.t('capabilities.kind')} value={reasoning.kind}
                        disabled={disabled} scope={scope} canStart={canStart}
                        onChange={(selectedValue) => update({ reasoning: defaultReasoning(selectedValue as ReasoningKind) })}
                        options={kindOptions.map(kind => ({ value: kind, label: t.t(`capabilities.kind.${kind}`) }))} />
                </label> : null}
            </div>
            {reasoning.kind === 'effort' ? <EffortFields disabled={disabled} scope={[scope, value.parameterStyle]} canStart={canStart} reasoning={reasoning} onChange={(next) => update({ reasoning: next })} /> : null}
            {reasoning.kind === 'budget' ? <div className="form-grid">
                <label className="field">{t.t('capabilities.budgetMin')}<input type="number" min={0} value={reasoning.minTokens} onChange={(event) => update({ reasoning: { ...reasoning, minTokens: number(event.target.value) } })} /></label>
                <label className="field">{t.t('capabilities.budgetMax')}<input type="number" min={1} value={reasoning.maxTokens} onChange={(event) => update({ reasoning: { ...reasoning, maxTokens: number(event.target.value) } })} /></label>
                <label className="field">{t.t('capabilities.budgetDefault')}<input type="number" min={0} placeholder={t.t('capabilities.noDefault')} value={reasoning.defaultTokens ?? ''} onChange={(event) => {
                    const defaultTokens = optionalNumber(event.target.value)
                    const { defaultTokens: _dropped, ...rest } = reasoning
                    update({ reasoning: defaultTokens === undefined ? rest : { ...rest, defaultTokens } })
                }} /></label>
            </div> : null}
            {reasoning.kind !== 'unsupported' ? <label className="checkbox"><input type="checkbox" checked={reasoning.canDisable} onChange={(event) => update({ reasoning: { ...reasoning, canDisable: event.target.checked } })} />{t.t('capabilities.canDisable')}</label> : null}
            <label className="checkbox"><input type="checkbox" checked={value.temperature.supported} onChange={(event) => update({ temperature: event.target.checked ? { supported: true, min: 0, max: protocol === 'anthropic-messages' ? 1 : 2 } : { supported: false } })} />{t.t('capabilities.temperatureSupported')}</label>
            {value.temperature.supported ? <TemperatureFields temperature={value.temperature} onChange={(temperature) => update({ temperature })} /> : null}
            <label className="checkbox"><input type="checkbox" checked={value.maxOutputTokens !== undefined} onChange={(event) => {
                const { maxOutputTokens: _dropped, ...rest } = value
                onChange(event.target.checked ? { ...rest, maxOutputTokens: { min: 1, max: 8192 } } : rest)
            }} />{t.t('capabilities.maxTokensLimited')}</label>
            {value.maxOutputTokens ? <div className="form-grid">
                <label className="field">{t.t('capabilities.maxTokensMin')}<input type="number" min={1} value={value.maxOutputTokens.min} onChange={(event) => update({ maxOutputTokens: { min: number(event.target.value), max: value.maxOutputTokens?.max ?? 1 } })} /></label>
                <label className="field">{t.t('capabilities.maxTokensMax')}<input type="number" min={1} value={value.maxOutputTokens.max} onChange={(event) => update({ maxOutputTokens: { min: value.maxOutputTokens?.min ?? 1, max: number(event.target.value) } })} /></label>
            </div> : null}
            <label className="checkbox"><input type="checkbox" checked={constrained} onChange={(event) => {
                const { constraints: _dropped, ...rest } = value
                onChange(event.target.checked ? { ...rest, constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }] } : rest)
            }} />{t.t('capabilities.noTemperatureWhileReasoning')}</label>
            {reasons.length ? <p className="alert" role="status">{reasons.map((reason) => { const key = `issue.${reason}`; return t.has(key) ? t.t(key) : reason }).join(' ')}</p> : null}
            <div className="row"><button type="button" className="capability-reset" disabled={disabled} onClick={onReset}><RefreshIcon />{t.t('capabilities.reset')}</button></div>
        </div>
    )
}

function TemperatureFields({ temperature, onChange }: {
    temperature: Extract<TemperatureCapability, { supported: true }>
    onChange: (temperature: Extract<TemperatureCapability, { supported: true }>) => void
}) {
    const t = useMessages(optionsMessages)
    return (
        <div className="form-grid">
            <label className="field">{t.t('capabilities.temperatureMin')}<input type="number" step="0.1" min={0} max={2} value={temperature.min} onChange={(event) => onChange({ ...temperature, min: Number(event.target.value) })} /></label>
            <label className="field">{t.t('capabilities.temperatureMax')}<input type="number" step="0.1" min={0} max={2} value={temperature.max} onChange={(event) => onChange({ ...temperature, max: Number(event.target.value) })} /></label>
            <label className="field">{t.t('capabilities.temperatureDefault')}<input type="number" step="0.1" placeholder={t.t('capabilities.noDefault')} value={temperature.defaultValue ?? ''} onChange={(event) => {
                const { defaultValue: _dropped, ...rest } = temperature
                onChange(event.target.value === '' ? rest : { ...rest, defaultValue: Number(event.target.value) })
            }} /></label>
        </div>
    )
}

function EffortFields({ reasoning, onChange, disabled, scope, canStart }: {
    disabled: boolean
    scope: unknown
    canStart: (() => boolean) | undefined
    reasoning: Extract<ReasoningCapability, { kind: 'effort' }>
    onChange: (reasoning: Extract<ReasoningCapability, { kind: 'effort' }>) => void
}) {
    const t = useMessages(optionsMessages)
    const [text, setText] = useState(reasoning.values.join(', '))
    const commit = (): void => {
        const values = [...new Set(text.split(',').map((item) => item.trim()).filter((item) => item.length > 0))].slice(0, 16)
        setText(values.join(', '))
        const { defaultValue: _dropped, ...rest } = reasoning
        const defaultValue = reasoning.defaultValue !== undefined && values.includes(reasoning.defaultValue) ? reasoning.defaultValue : undefined
        onChange(defaultValue === undefined ? { ...rest, values } : { ...rest, values, defaultValue })
    }
    return (
        <div className="form-grid">
            <label className="field">{t.t('capabilities.effortValues')}
                <input value={text} maxLength={1100} onChange={(event) => setText(event.target.value)} onBlur={commit} />
            </label>
            <label className="field">{t.t('capabilities.effortDefault')}
                <PageSelect label={t.t('capabilities.effortDefault')} value={reasoning.defaultValue ?? ''}
                    disabled={disabled} scope={scope} canStart={canStart}
                    onChange={(selectedValue) => {
                        const { defaultValue: _dropped, ...rest } = reasoning
                        onChange(selectedValue === '' ? rest : { ...rest, defaultValue: selectedValue })
                    }}
                    options={[
                        { value: '', label: t.t('capabilities.noDefault') },
                        ...reasoning.values.map(effort => ({ value: effort, label: effort })),
                    ]} />
            </label>
        </div>
    )
}
