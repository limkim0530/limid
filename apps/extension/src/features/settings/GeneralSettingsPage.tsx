import { PageSelect } from '../../ui/page-controls/PageSelect'
import { autoTargetsSchema, type Settings } from '@limid/contracts'
import type { ModelCatalogs } from '@limid/model-capabilities'
import { useCallback, useMemo, useState, type SyntheticEvent } from 'react'
import { languageName, languageOptions } from '../../i18n/language-names'
import { optionsMessages } from '../../i18n/messages/options'
import { workerMessages } from '../../i18n/messages/worker'
import { useMessages } from '../../i18n/react'
import type { ConsentClient } from '../../platform/chrome/runtime/consent-client'
import type { HistoryClient } from '../../platform/chrome/runtime/history-client'
import type { SettingsClient } from '../../platform/chrome/runtime/settings-client'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import type { SpeechSynthesizer } from '../../platform/web-speech/web-speech-synthesizer'
import { ConsentSection } from '../consent/ConsentSection'
import { AppearanceSettingsSection } from '../appearance/AppearanceSettingsSection'
import { DataSection } from '../data/DataSection'
import { ResetSettingsSection } from '../data/ResetSettingsSection'
import type { BackupSectionOptions } from '../data/backup/BackupSection'
import type { BackupClients } from '../data/backup/use-backup'
import type { SyncClient } from '../../platform/chrome/runtime/sync-client'
import { HistorySettingsSection } from '../history/HistorySettingsSection'
import { SelectionSettingsSection } from '../selection/options/SelectionSettingsSection'
import { SiteRulesSection } from '../sites/SiteRulesSection'
import { SpeechSettingsSection } from '../speech/SpeechSettingsSection'
import { VocabularySettingsSection } from '../vocabulary/VocabularySettingsSection'
import { AboutSection, type AboutSectionProps } from '../about/AboutSection'
import { GENERAL_GROUPS, type GeneralGroup } from './general-groups'
import type { GeneralNavigation, GeneralNavigationView } from './general-navigation'
import { GeneralSectionContext, type GeneralSectionScope } from './general-section-context'
import type { SettingsMutationLease } from './settings-read-owner'
import { OcrSettingsSection } from './OcrSettingsSection'
import { SettingsRow } from './SettingsRow'
import { CheckboxSwitch } from '../../ui/CheckboxSwitch'

export interface GeneralSettingsPageProps {
    navigation: GeneralNavigation
    view: GeneralNavigationView
    draft: Settings
    /** The stored model catalog, for the picture hints of the recognition model. */
    catalogs: ModelCatalogs
    dirty: boolean
    disabled: boolean
    onEdit: (scope: GeneralSectionScope, update: (latest: Settings) => Settings) => void
    settings: SettingsClient
    history: HistoryClient
    vocabulary: VocabularyClient
    speech: SpeechSynthesizer
    backup: BackupClients
    backupOptions: BackupSectionOptions | undefined
    sync?: SyncClient | undefined
    consent?: ConsentClient | undefined
    about?: AboutSectionProps | undefined
    beginReset: () => SettingsMutationLease | undefined
    beginSettingsImport: () => SettingsMutationLease | undefined
    isDisabled: () => boolean
    onReset: (next: Settings) => void
    onSettingsImported: (next: Settings) => void
    onOpenBackup: () => void
    /** Opens the browser's own shortcut settings; a page cannot link to them. */
    onOpenShortcuts: () => void
}

/** Each visited group keeps one instance. Only the active group exposes controls or a preview. */
export function GeneralSettingsPage(props: GeneralSettingsPageProps) {
    const { navigation, view, disabled } = props
    const t = useMessages(optionsMessages)
    const [importPreview, setImportPreview] = useState(false)
    const onImportStateChange = useCallback((loaded: boolean): void => { if (navigation.current()) setImportPreview(loaded) }, [navigation])
    return <div className="general-page" hidden={!view.visible}>
            {GENERAL_GROUPS.filter(group => view.visited.includes(group)).map(group => {
                const scope = navigation.scope(group)
                const rejectInactive = (event: SyntheticEvent): void => { if (!scope.canStart()) { event.preventDefault(); event.stopPropagation() } }
                return <GeneralSectionContext.Provider value={scope} key={group}>
                    <section className="general-editor" data-settings-panel={group} data-general-panel={group} hidden={!view.visible || view.selected !== group}
                        onClickCapture={rejectInactive} onChangeCapture={rejectInactive} onInputCapture={rejectInactive}>
                        <div className="settings-title"><h2 id={`general-${group}-heading`} data-settings-heading={group} tabIndex={-1}>{t.t(`general.group.${group}`)}{group === 'data' && importPreview ? <span aria-hidden="true">{t.t('data.importSuffix')}</span> : null}</h2></div>
                        <fieldset className="borderless stack" disabled={disabled}><GeneralGroupContent {...props} group={group} scope={scope} onImportStateChange={onImportStateChange} /></fieldset>
                    </section>
                </GeneralSectionContext.Provider>
            })}
    </div>
}

function GeneralGroupContent({ group, scope, onImportStateChange, ...props }: GeneralSettingsPageProps & { group: GeneralGroup; scope: GeneralSectionScope; onImportStateChange: (loaded: boolean) => void }) {
    const { draft, onEdit } = props
    const t = useMessages(optionsMessages)
    const menu = useMessages(workerMessages)
    const languages = useMemo(() => languageOptions(t.locale), [t.locale])
    const edit = (update: (latest: Settings) => Settings): void => onEdit(scope, update)
    switch (group) {
        case 'translation': return <>
            <section className="ui-group" aria-labelledby="translation-defaults-heading">
                <h3 id="translation-defaults-heading" className="ui-group-label">{t.t('general.translationDefaults')}</h3>
                <div className="ui-card">
                    <SettingsRow label={t.t('general.sourceLanguage')} hint={t.t('general.sourceLanguageHint')} htmlFor="settings-source-language">
                        <PageSelect id="settings-source-language" label={t.t('general.sourceLanguage')} value={draft.translation.sourceLanguage}
                            disabled={props.disabled} scope={scope.identity} canStart={() => scope.canStart()}
                            onChange={selectedValue => {
                                const sourceLanguage = selectedValue
                                edit(latest => ({ ...latest, translation: { ...latest.translation, sourceLanguage } }))
                            }}
                            options={[
                                { value: 'auto', label: languageName('auto', t.locale) },
                                ...languages.map(([id, name]) => ({ value: id, label: name })),
                            ]} />
                    </SettingsRow>
                    <SettingsRow label={t.t('general.targetLanguage')} htmlFor="settings-target-language">
                        <PageSelect id="settings-target-language" label={t.t('general.targetLanguage')} value={draft.translation.targetLanguage}
                            disabled={props.disabled} scope={scope.identity} canStart={() => scope.canStart()}
                            onChange={selectedValue => {
                                const targetLanguage = selectedValue
                                edit(latest => ({ ...latest, translation: { ...latest.translation, targetLanguage } }))
                            }}
                            options={[{ value: 'auto', label: t.t('general.autoTarget') }, ...languages.map(([id, name]) => ({ value: id, label: name }))]} />
                    </SettingsRow>
                    {draft.translation.targetLanguage === 'auto' ? <>
                        <p className="hint card-note">{t.t('general.autoTargetsHint')}</p>
                        {(['first', 'second'] as const).map(field => <SettingsRow key={field} label={t.t(field === 'first' ? 'general.firstLanguage' : 'general.secondLanguage')} htmlFor={`settings-${field}-language`}>
                            <PageSelect id={`settings-${field}-language`} label={t.t(field === 'first' ? 'general.firstLanguage' : 'general.secondLanguage')}
                                value={draft.translation.autoTargets[field]} disabled={props.disabled} scope={scope.identity} canStart={() => scope.canStart()}
                                onChange={value => edit(latest => ({ ...latest, translation: { ...latest.translation, autoTargets: { ...latest.translation.autoTargets, [field]: value } } }))}
                                options={languages.map(([id, name]) => ({ value: id, label: name }))} />
                        </SettingsRow>)}
                        {!autoTargetsSchema.safeParse(draft.translation.autoTargets).success ? <p className="alert card-alert" role="alert">{t.t('general.autoTargetsInvalid')}</p> : null}
                    </> : null}
                </div>
            </section>
            <section className="ui-group" aria-labelledby="results-heading">
                <h3 id="results-heading" className="ui-group-label">{t.t('results.title')}</h3>
                <div className="ui-card">
                    <SettingsRow label={t.t('results.markdown')} hint={t.t('results.actionFormatsHint')} htmlFor="settings-markdown">
                        <CheckboxSwitch id="settings-markdown" label={t.t('results.markdown')} checked={draft.rendering.markdown} onChange={markdown => {
                            edit(latest => ({ ...latest, rendering: { ...latest.rendering, markdown } }))
                        }} />
                    </SettingsRow>
                    <SettingsRow label={t.t('results.wordHover')} hint={t.t('results.wordHoverHint')} htmlFor="settings-word-hover" hintId="word-hover-help">
                        <CheckboxSwitch id="settings-word-hover" label={t.t('results.wordHover')} checked={draft.rendering.wordHover} describedBy="word-hover-help" onChange={wordHover => {
                            edit(latest => ({ ...latest, rendering: { ...latest.rendering, wordHover } }))
                        }} />
                    </SettingsRow>
                </div>
            </section>
            <section className="ui-group" aria-labelledby="lookup-heading">
                <h3 id="lookup-heading" className="ui-group-label">{t.t('lookup.title')}</h3>
                <div className="ui-card">
                    <SettingsRow label={t.t('lookup.automatic')} hint={t.t('lookup.automaticHint')} htmlFor="settings-lookup-automatic">
                        <CheckboxSwitch id="settings-lookup-automatic" label={t.t('lookup.automatic')} checked={draft.rendering.lookupAutomatically}
                            onChange={lookupAutomatically => edit(latest => ({ ...latest, rendering: { ...latest.rendering, lookupAutomatically } }))} />
                    </SettingsRow>
                    <SettingsRow label={t.t('lookup.readAloud')} htmlFor="settings-lookup-read-aloud">
                        <CheckboxSwitch id="settings-lookup-read-aloud" label={t.t('lookup.readAloud')} checked={draft.rendering.readLookupAloud}
                            onChange={readLookupAloud => edit(latest => ({ ...latest, rendering: { ...latest.rendering, readLookupAloud } }))} />
                    </SettingsRow>
                </div>
            </section>
        </>
        case 'appearance': return <AppearanceSettingsSection disabled={props.disabled} value={draft.appearance} onChange={appearance => edit(latest => ({ ...latest, appearance }))} />
        case 'selection': return <SelectionSettingsSection value={draft.selection} card={draft.quickCard} onChange={selection => edit(latest => ({ ...latest, selection }))} onCardChange={quickCard => edit(latest => ({ ...latest, quickCard }))}
            contextMenu={draft.contextMenu !== false} onContextMenuChange={shown => edit(({ contextMenu: _previous, ...latest }) => shown ? latest : { ...latest, contextMenu: false })} />
        case 'ocr': return <OcrSettingsSection disabled={props.disabled} providers={draft.providers} catalogs={props.catalogs} value={draft.ocr} onChange={ocr => edit(latest => ({ ...latest, ocr }))} />
        case 'sites': return <SiteRulesSection disabled={props.disabled} actions={draft.actions} providers={draft.providers} value={draft.sites} onChange={sites => edit(latest => ({ ...latest, sites }))} />
        case 'learning': return <>
            <HistorySettingsSection value={draft.history} onChange={history => edit(latest => ({ ...latest, history }))} client={props.history} />
            <VocabularySettingsSection value={draft.vocabulary} onChange={vocabulary => edit(latest => ({ ...latest, vocabulary }))} client={props.vocabulary} />
        </>
        case 'speech': return <SpeechSettingsSection disabled={props.disabled} value={draft.speech} onChange={speech => edit(latest => ({ ...latest, speech }))} synthesizer={props.speech} />
        case 'data': return <DataSection sync={props.sync} backup={props.backup} dirty={props.dirty} settingsBusy={props.disabled} beginSettingsImport={props.beginSettingsImport} onSettingsImported={props.onSettingsImported} backupOptions={props.backupOptions} onImportStateChange={onImportStateChange}
            reminder={{ enabled: draft.backupReminder !== false, onChange: enabled => edit(({ backupReminder: _previous, ...latest }) => enabled ? latest : { ...latest, backupReminder: false }) }} />
        case 'shortcuts': return <section className="ui-group shortcuts-section">
            <h3 className="ui-group-label">{t.t('shortcuts.title')}</h3>
            <div className="ui-card">
                <SettingsRow label={t.t('shortcuts.panel')}>{keys(['Alt/Option', 'Shift', 'S'])}</SettingsRow>
                <SettingsRow label={t.t('shortcuts.selection')}>{keys(['Alt/Option', 'Shift', 'T'])}</SettingsRow>
                <SettingsRow label={t.t('shortcuts.region')}>{keys(['Alt/Option', 'Shift', 'O'])}</SettingsRow>
                <p className="hint card-note">{t.t('shortcuts.customize')} <button type="button" className="link" onClick={() => { if (scope.canStart()) props.onOpenShortcuts() }}>{t.t('shortcuts.open')}</button></p>
            </div>
        </section>
        case 'privacy': return <>{props.consent ? <ConsentSection client={props.consent} unsaved={props.dirty} /> : null}<div className="ui-card privacy-card">
            <div className="privacy-section"><h3>{t.t('privacy.keysTitle')}</h3><p className="hint">{t.t('privacy.keys')}</p></div>
            <div className="privacy-section"><h3>{t.t('privacy.recordsTitle')}</h3><p className="hint">{t.t('privacy.history')}</p></div>
            <div className="privacy-section"><h3>{t.t('privacy.sendTitle')}</h3><p className="hint">{t.t('privacy.sendText')}</p><p className="hint">{t.t('privacy.contextMenu', { menu: menu.t('menu.translate') })}</p></div>
            <div className="privacy-section"><h3>{t.t('privacy.catalogTitle')}</h3><p className="hint">{t.t('privacy.speech')} {t.t('privacy.catalog')}</p></div>
            <div className="privacy-section"><h3>{t.t('privacy.servicesTitle')}</h3><p className="hint">{t.t('privacy.responses')} {t.t('privacy.plainHttp')}</p></div>
        </div></>
        case 'reset': return <ResetSettingsSection settings={props.settings} onReset={props.onReset} beginReset={props.beginReset} isDisabled={props.isDisabled} disabled={props.disabled} onOpenBackup={props.onOpenBackup} />
        case 'about': return props.about ? <AboutSection {...props.about} /> : null
    }
}
const keys = (parts: string[]) => parts.flatMap((key, index) => index === 0 ? [<kbd key={key}>{key}</kbd>] : [' + ', <kbd key={key}>{key}</kbd>])
