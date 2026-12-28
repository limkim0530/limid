import { PageSelect } from '../../ui/page-controls/PageSelect'
import { MAX_SITE_RULES, THEMES, type SiteOverride, type SitesSettings } from '@limid/contracts'
import { displaySitePattern, normalizeSitePattern } from '@limid/core/sites'
import { useId, useState, type ReactNode } from 'react'
import { languageName, languageOptions } from '../../i18n/language-names'
import { displayActionName } from '../../i18n/action-names'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import { isTheme } from '../appearance/apply-theme'
import { useGeneralSection } from '../settings/general-section-context'
import { hasTarget, ModelTargetSelect, type ModelProvider } from '../settings/ModelTargetSelect'
import { SettingsRow } from '../settings/SettingsRow'
import { CheckboxSwitch } from '../../ui/CheckboxSwitch'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { ChevronRightIcon, CloseIcon, PlusIcon, TrashIcon } from '../../ui/icons'

function PatternName({ pattern }: { pattern: string }) {
    const display = displaySitePattern(pattern)
    return <span className="site-pattern">{display !== pattern ? <span dir="auto">{display}</span> : null}<code dir="ltr">{pattern}</code></span>
}

/** Bounded, canonical pattern lists; edits stay in the Options draft. */
function PatternList({ kind, patterns, onChange, intro, children }: { kind: 'excluded' | 'included' | 'overrides'; patterns: string[]; onChange: (patterns: string[]) => void; intro?: ReactNode; children?: ReactNode }) {
    const t = useMessages(optionsMessages)
    const scope = useGeneralSection()
    const [input, setInput] = useState('')
    const [message, setMessage] = useState<'sites.invalid' | 'sites.duplicate'>()
    const full = patterns.length >= MAX_SITE_RULES
    const labels = {
        excluded: { title: 'sites.excludedTitle', input: 'sites.input', add: 'sites.add', list: 'sites.list', empty: 'sites.empty' },
        included: { title: 'sites.includedTitle', input: 'sites.includedInput', add: 'sites.includedAdd', list: 'sites.includedList', empty: 'sites.includedEmpty' },
        overrides: { title: 'sites.overridesTitle', input: 'sites.overrideInput', add: 'sites.overrideAdd', list: 'sites.overridesTitle', empty: 'sites.overridesEmpty' },
    } as const
    const copy = labels[kind]
    const add = (): void => {
        if (!scope.canStart() || full) return
        const result = normalizeSitePattern(input)
        if (!result.ok) { setMessage('sites.invalid'); return }
        if (patterns.includes(result.rule)) { setMessage('sites.duplicate'); setInput(''); return }
        onChange([...patterns, result.rule])
        setInput('')
        setMessage(undefined)
    }
    return <section className="ui-group site-group" aria-label={t.t(copy.title)}>
        <h4 className="ui-group-label">{t.t(copy.title)}</h4>
        <div className="ui-card ui-card-padded stack">
            {intro}
            <div className="row site-add"><input type="text" aria-label={t.t(copy.input)} placeholder="example.com/docs/*" autoComplete="off" spellCheck={false} value={input} disabled={full}
                onChange={(event) => { if (scope.canStart()) { setInput(event.target.value); setMessage(undefined) } }}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add() } }} />
                <button type="button" disabled={full || !input.trim()} onClick={add}><PlusIcon />{t.t(copy.add)}</button></div>
            {message ? <p className="alert" role={message === 'sites.invalid' ? 'alert' : 'status'}>{t.t(message)}</p> : null}
            {full ? <p className="hint" role="status">{t.t('sites.full', { count: MAX_SITE_RULES })}</p> : null}
            {!patterns.length ? <p className="hint">{t.t(copy.empty)}</p> : kind !== 'overrides' ? <ul className="site-list" aria-label={t.t(copy.list)}>{patterns.map((pattern) => <li key={pattern}>
                <PatternName pattern={pattern} /><button type="button" className="icon-button" aria-label={t.t('sites.remove', { rule: pattern })} onClick={() => onChange(patterns.filter((item) => item !== pattern))}><CloseIcon /></button>
            </li>)}</ul> : null}
            {children}
        </div>
    </section>
}

/** Same control and wording as an action's model override; a deleted choice stays visible until the user replaces it. */
function ModelField({ value, providers, onChange, disabled }: { disabled: boolean; value: SiteOverride; providers: readonly ModelProvider[]; onChange: (value: SiteOverride) => void }) {
    const t = useMessages(optionsMessages)
    const hintId = useId()
    const missing = value.model && !hasTarget(providers, value.model)
    return <div className="stack site-field-full"><label className="field">{t.t('action.providerAndModel')}<ModelTargetSelect label={t.t('action.providerAndModel')} value={value.model}
        providers={providers} none={t.t('sites.inherit')} disabled={disabled} scope={value.pattern} describedBy={missing ? hintId : undefined}
        onChange={model => { const { model: _previous, ...rest } = value; onChange(model ? { ...rest, model } : rest) }} /></label>
        {missing ? <p id={hintId} className="alert" role="status">{t.t('sites.modelMissingHint')}</p> : null}
    </div>
}

function OverrideEditor({ value, actions, providers, onChange, onRemove, disabled }: { disabled: boolean; value: SiteOverride; actions: { id: string; name: string }[]; providers: readonly ModelProvider[]; onChange: (value: SiteOverride) => void; onRemove: () => void }) {
    const t = useMessages(optionsMessages)
    const scope = useGeneralSection()
    const languages = languageOptions(t.locale)
    const edit = (field: keyof Omit<SiteOverride, 'pattern' | 'model'>, raw: string): void => {
        if (!scope.canStart()) return
        const next = { ...value }
        if (raw === '') {
            if (field === 'sourceLanguage') delete next.sourceLanguage
            else if (field === 'targetLanguage') delete next.targetLanguage
            else if (field === 'actionId') delete next.actionId
            else if (field === 'inputControls') delete next.inputControls
            else if (field === 'autoOpen') delete next.autoOpen
            else delete next.theme
        }
        else if (field === 'inputControls' || field === 'autoOpen') next[field] = raw === 'true'
        else if (field === 'theme') { if (!isTheme(raw)) return; next.theme = raw }
        else next[field] = raw
        onChange(next)
    }
    return <details className="site-override" open><summary><ChevronRightIcon /><PatternName pattern={value.pattern} /></summary><fieldset className="borderless stack details-body" aria-label={value.pattern}>
        <div className="site-fields">{(['sourceLanguage', 'targetLanguage'] as const).map((field) => <label className="field" key={field}>{t.t(field === 'sourceLanguage' ? 'general.sourceLanguage' : 'general.targetLanguage')}
            <PageSelect label={t.t(field === 'sourceLanguage' ? 'general.sourceLanguage' : 'general.targetLanguage')} value={value[field] ?? ''}
                disabled={disabled} scope={[scope.identity, value.pattern]} canStart={() => scope.canStart()}
                onChange={(selectedValue) => edit(field, selectedValue)}
                options={[
                    { value: '', label: t.t('sites.inherit') },
                    { value: 'auto', label: field === 'sourceLanguage' ? languageName('auto', t.locale) : t.t('general.autoTarget') },
                    ...languages.map(([id, name]) => ({ value: id, label: name })),
                ]} /></label>)}
            <label className="field site-field-full">{t.t('sites.action')}<PageSelect label={t.t('sites.action')} value={value.actionId ?? ''}
                disabled={disabled} scope={[scope.identity, value.pattern]} canStart={() => scope.canStart()}
                onChange={(selectedValue) => edit('actionId', selectedValue)}
                options={[
                    { value: '', label: t.t('sites.inherit') },
                    ...actions.map(action => ({ value: action.id, label: displayActionName(action, t.locale) })),
                ]} /></label>
            <ModelField disabled={disabled} value={value} providers={providers} onChange={onChange} />
            {(['inputControls', 'autoOpen'] as const).map((field) => <label className="field" key={field}>{t.t(field === 'inputControls' ? 'sites.controls' : 'sites.autoOpen')}<PageSelect label={t.t(field === 'inputControls' ? 'sites.controls' : 'sites.autoOpen')} value={value[field] === undefined ? '' : String(value[field])}
                disabled={disabled} scope={[scope.identity, value.pattern]} canStart={() => scope.canStart()}
                onChange={(selectedValue) => edit(field, selectedValue)}
                options={[
                    { value: '', label: t.t('sites.inherit') },
                    { value: 'true', label: t.t('sites.on') },
                    { value: 'false', label: t.t('sites.off') },
                ]} /></label>)}
            <label className="field site-field-full">{t.t('sites.theme')}<PageSelect label={t.t('sites.theme')} value={value.theme ?? ''}
                disabled={disabled} scope={[scope.identity, value.pattern]} canStart={() => scope.canStart()}
                onChange={selectedValue => edit('theme', selectedValue)}
                options={[
                    { value: '', label: t.t('sites.inherit') },
                    ...THEMES.map(theme => ({ value: theme, label: t.t(`appearance.${theme}`) })),
                ]} /></label>
        </div><button type="button" className="quiet danger align-start" aria-label={t.t('sites.removePreference', { rule: value.pattern })} onClick={onRemove}><TrashIcon />{t.t('sites.removeOverride')}</button>
    </fieldset></details>
}

export function SiteRulesSection({ value, actions = [], providers = [], onChange, disabled = false }: { disabled?: boolean; value: SitesSettings; actions?: { id: string; name: string }[]; providers?: readonly ModelProvider[]; onChange: (value: SitesSettings) => void }) {
    const t = useMessages(optionsMessages)
    const included = value.included
    const overrides = value.overrides
    return <section className="stack sites-section" aria-label={t.t('sites.label')}>
        <h3 className="sr-only">{t.t('sites.title')}</h3>
        <div className="ui-card">
            <SettingsRow label={t.t('sites.pause')} hint={t.t('sites.pauseHint')} htmlFor="settings-sites-paused">
                <CheckboxSwitch id="settings-sites-paused" label={t.t('sites.pause')} checked={value.paused} onChange={paused => onChange({ ...value, paused })} />
            </SettingsRow>
            <SettingsRow label={t.t('sites.mode')} hint={t.t('sites.modeHint')}>
                <SegmentedControl name="site-mode" label={t.t('sites.mode')} value={value.mode}
                    options={[{ value: 'exclude', label: t.t('sites.excludeMode') }, { value: 'include', label: t.t('sites.includeMode') }]}
                    onChange={mode => onChange({ ...value, mode })} />
            </SettingsRow>
            <div className="card-footer stack">
                <p className="hint">{t.t('sites.patternHint')}</p>
                {value.mode === 'include' && !included.length ? <p className="hint" role="status">{t.t('sites.includeEmptyNotice')}</p> : null}
            </div>
        </div>
        <PatternList kind="excluded" patterns={value.excluded} onChange={(excluded) => onChange({ ...value, excluded })} />
        <PatternList kind="included" patterns={included} onChange={(next) => onChange({ ...value, included: next })} />
        <PatternList kind="overrides" patterns={overrides.map((item) => item.pattern)}
            onChange={(patterns) => onChange({ ...value, overrides: patterns.map((pattern) => overrides.find((item) => item.pattern === pattern) ?? { pattern }) })}
            intro={<div className="site-overrides-intro stack">
                <p className="hint">{t.t('sites.overridesHint')}</p>
                <p className="hint">{t.t('sites.modelHint')}</p>
                <p className="hint">{t.t('sites.themeHint')}</p>
            </div>}>
            {overrides.map((item, index) => <OverrideEditor disabled={disabled} key={item.pattern} value={item} actions={actions} providers={providers} onChange={(next) => onChange({ ...value, overrides: overrides.map((existing, i) => i === index ? next : existing) })} onRemove={() => onChange({ ...value, overrides: overrides.filter((_, i) => i !== index) })} />)}
        </PatternList>
    </section>
}
