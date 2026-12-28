import { isApiKeyMissing, type HistoryImportResult, type Settings, type VocabularyImportResult } from '@limid/contracts'
import { MIN_PASSPHRASE_LENGTH } from '@limid/contracts/backup-limits'
import { useEffect, useRef, useState } from 'react'
import { failureText, isPublicErrorCarrier } from '../../../i18n/describe-error'
import { commonMessages, type CommonMessages } from '../../../i18n/messages/common'
import { optionsMessages, type OptionsMessages } from '../../../i18n/messages/options'
import { useLocale, useMessages } from '../../../i18n/react'
import type { Translator } from '../../../i18n/translator'
import type { LastBackupClient } from '../../../platform/chrome/runtime/backup-reminder-client'
import type { SettingsMutationLease } from '../../settings/settings-read-owner'
import { useGeneralExit, useGeneralSection, type SettingsVisibleScope } from '../../settings/general-section-context'
import { canFocusSettingsTarget } from '../../settings/use-settings-focus'
import { SettingsRow } from '../../settings/SettingsRow'
import { CheckboxSwitch } from '../../../ui/CheckboxSwitch'
import { FilePicker } from '../../../ui/page-controls/FilePicker'
import { LearningExportSegment } from './LearningExportSegment'
import { useLastBackup } from './use-last-backup'
import { useBackup, type BackupClients, type BackupState, type BlockOutcome, type KeyImport, type UseBackupOptions } from './use-backup'

export type BackupSectionOptions = Pick<UseBackupOptions, 'now' | 'appVersion' | 'download'>

export interface BackupSectionProps {
    clients: BackupClients
    /** Unsaved page edits block export and import so the file and the store cannot disagree. */
    dirty: boolean
    onSettingsImported: (next: Settings) => void
    options?: BackupSectionOptions | undefined
    settingsBusy?: boolean | undefined
    beginSettingsImport?: (() => SettingsMutationLease | undefined) | undefined
    onImportStateChange?: ((loaded: boolean) => void) | undefined
    reminder: BackupReminderSetting
}

/** The "Backup reminder" switch; a normal setting that takes effect when the page is saved. */
export interface BackupReminderSetting { enabled: boolean; onChange: (enabled: boolean) => void }

/** The JSON backup, learning export and import segments share one Data operation. */
export function BackupSection({ clients, dirty, onSettingsImported, options, settingsBusy, beginSettingsImport, onImportStateChange, reminder }: BackupSectionProps) {
    const scope = useGeneralSection()
    const state = useBackup(clients, { onSettingsImported, ...options, canExport: !dirty, settingsBusy, beginSettingsImport, scope })
    useEffect(() => { onImportStateChange?.(state.loaded !== undefined) }, [state.loaded, onImportStateChange])
    return (
        <>
            <ExportSegment state={state} dirty={dirty} lastBackup={clients.lastBackup} reminder={reminder} />
            <LearningExportSegment state={state} dirty={dirty} />
            <ImportSegment state={state} dirty={dirty} />
        </>
    )
}

/** Reasons only this section explains come first; their texts stay out of the messages every page loads. */
function ownFailureText(group: 'backup' | 'import', reason: unknown, t: Translator<OptionsMessages>, common: Translator<CommonMessages>): string {
    const key = isPublicErrorCarrier(reason) ? `${group}.error.${reason.error.reason ?? ''}` : ''
    return t.has(key) ? t.t(key) : failureText(reason, common, t.t(group === 'backup' ? 'backup.exportFailed' : 'import.failed'))
}

function ExportSegment({ state, dirty, lastBackup, reminder }: { state: BackupState; dirty: boolean; lastBackup: LastBackupClient | undefined; reminder: BackupReminderSetting }) {
    const t = useMessages(optionsMessages)
    const locale = useLocale()
    const last = useLastBackup(lastBackup)
    const common = useMessages(commonMessages)
    const { counts, effectiveExportBlocks } = state
    const buttonRef = useRef<HTMLButtonElement>(null)
    const keysRef = useRef<HTMLInputElement>(null)
    const focusRef = useRef<{ restore: boolean; moved: boolean; visible: SettingsVisibleScope | undefined } | undefined>(undefined)
    const [passphrase, setPassphrase] = useState('')
    const [repeated, setRepeated] = useState('')
    const clearPassphrase = (): void => { setPassphrase(''); setRepeated('') }
    useGeneralExit(() => { focusRef.current = undefined; clearPassphrase() })
    useEffect(() => { if (state.exported) clearPassphrase() }, [state.exported])
    useEffect(() => {
        const moved = (event: FocusEvent): void => {
            if (focusRef.current && event.target !== buttonRef.current && event.target !== document.body) focusRef.current.moved = true
        }
        document.addEventListener('focusin', moved)
        return () => { document.removeEventListener('focusin', moved); focusRef.current = undefined }
    }, [])
    useEffect(() => {
        if (state.exporting) return
        const attempt = focusRef.current
        focusRef.current = undefined
        // An export with keys clears the passphrase, which disables the button again.
        const target = state.exported && keysRef.current?.checked && !keysRef.current.disabled ? keysRef.current : buttonRef.current
        if (attempt?.restore && !attempt.moved && attempt.visible?.current() !== false && (state.exported || state.exportFailure !== undefined)
            && (document.activeElement === document.body || document.activeElement === buttonRef.current) && canFocusSettingsTarget(target)) target.focus()
    }, [state.exporting, state.exportKind, state.exported, state.exportFailure])
    const nothing = !effectiveExportBlocks.settings && !effectiveExportBlocks.history && !effectiveExportBlocks.vocabulary
    const entries = (count: number | undefined): string => ` · ${count === undefined ? t.t('backup.unknownCount') : t.t('backup.entries', { count })}`
    const progress = state.exportProgress
    const status = progress ? (progress.stage === 'transfer'
        ? t.t(progress.block === 'history' ? 'backup.readingHistory' : 'backup.readingVocabulary', { loaded: progress.loaded, total: progress.total })
        : t.t(progress.stage === 'settings' ? 'backup.readingSettings' : progress.stage === 'capture' ? 'backup.readingData' : 'backup.preparingFile'))
        : state.exported ? t.t('backup.exported') : ''
    const failure = ownFailureText('backup', state.exportFailure, t, common)
    const busy = state.exporting || state.importing || state.choosingFile
    const withKeys = state.includeKeys && state.exportBlocks.settings
    const tooShort = passphrase.length < MIN_PASSPHRASE_LENGTH
    const problem = tooShort ? t.t('backup.passphraseShort', { min: MIN_PASSPHRASE_LENGTH }) : passphrase !== repeated ? t.t('backup.passphraseMismatch') : ''
    return (
        <div className="ui-group" data-backup-segment="export">
            <div className="ui-group-head"><h4 className="ui-group-label">{t.t('backup.title')}</h4>{last ? <p className="hint" data-last-backup>{last.at === undefined ? t.t('backup.never')
                : t.t('backup.last', { time: new Date(last.at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}</p> : null}</div>
            <div className="ui-card">
                <div className="ui-card-padded stack">
                    <label className="checkbox"><input type="checkbox" checked={state.exportBlocks.settings} disabled={busy} onChange={(event) => state.setExportBlock('settings', event.target.checked)} />{t.t('backup.settings')}</label>
                    <label className="checkbox"><input type="checkbox" checked={state.exportBlocks.history} disabled={busy} onChange={(event) => state.setExportBlock('history', event.target.checked)} />{t.t('backup.history')}{entries(counts.history)}</label>
                    <label className="checkbox"><input type="checkbox" checked={state.exportBlocks.vocabulary} disabled={busy} onChange={(event) => state.setExportBlock('vocabulary', event.target.checked)} />{t.t('backup.vocabulary')}{entries(counts.vocabulary)}</label>
                    <label className="checkbox"><input ref={keysRef} type="checkbox" checked={state.includeKeys} disabled={busy || !state.exportBlocks.settings} onChange={(event) => state.setIncludeKeys(event.target.checked)} />{t.t('backup.includeKeys')}</label>
                    {withKeys ? <div className="stack backup-passphrase">
                        <p className="hint" id="backup-keys-hint">{t.t('backup.keysHint')}</p>
                        <div className="form-grid">
                            <label className="field">{t.t('backup.passphrase')}<input type="password" autoComplete="new-password" value={passphrase} disabled={busy} aria-describedby="backup-keys-hint backup-passphrase-problem" onChange={(event) => setPassphrase(event.target.value)} /></label>
                            <label className="field">{t.t('backup.passphraseAgain')}<input type="password" autoComplete="new-password" value={repeated} disabled={busy} aria-describedby="backup-passphrase-problem" onChange={(event) => setRepeated(event.target.value)} /></label>
                        </div>
                        <p className="hint" id="backup-passphrase-problem" role="status">{busy ? '' : problem}</p>
                    </div> : null}
                    <p className="hint">{t.t('backup.hint')}</p>
                    <div className="row">
                        <button ref={buttonRef} type="button" className="primary" disabled={dirty || busy || nothing || withKeys && problem !== ''} onClick={() => {
                            if (!state.canStart()) return
                            focusRef.current = { restore: document.activeElement === buttonRef.current, moved: false, visible: state.scope }
                            void state.exportBackup(withKeys ? passphrase : undefined)
                        }}>{state.exportKind === 'backup' ? t.t('backup.exporting') : t.t('backup.export')}</button>
                        {dirty ? <span className="hint">{t.t('backup.saveFirst')}</span> : null}
                    </div>
                    {status ? <p className="hint" role="status" aria-live="polite" data-backup-status>{status}</p> : null}
                    {state.exportFailure !== undefined ? <p className="alert" role="alert">{failure}</p> : null}
                </div>
                <SettingsRow label={t.t('backup.reminder')} hint={t.t('backup.reminderHint')} htmlFor="settings-backup-reminder" hintId="backup-reminder-hint">
                    <CheckboxSwitch id="settings-backup-reminder" label={t.t('backup.reminder')} checked={reminder.enabled} disabled={busy} describedBy="backup-reminder-hint" onChange={reminder.onChange} />
                </SettingsRow>
            </div>
        </div>
    )
}

function ImportSegment({ state, dirty }: { state: BackupState; dirty: boolean }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const locale = useLocale()
    const scope = useGeneralSection()
    const [confirm, setConfirm] = useState(false)
    const confirmRef = useRef(false)
    const confirmation = (next: boolean): void => { confirmRef.current = next; setConfirm(next) }
    const retireConfirmation = (): void => { confirmation(false) }
    useGeneralExit(retireConfirmation, retireConfirmation)
    const loaded = state.loaded
    const selected = loaded ? (['settings', 'history', 'vocabulary'] as const).filter((block) => state.importBlocks[block] && loaded.file[block] !== undefined) : []
    const onFile = (file: File): void => {
        if (!state.canStart()) return
        confirmation(false)
        void state.chooseFile(file)
    }
    const run = (): void => {
        if (!state.canStart() || !confirmRef.current) return
        confirmation(false)
        void state.importBackup()
    }
    const exportedAt = (value: string): string => {
        const date = new Date(value)
        return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale)
    }
    const names = (providers: string[]): string => providers.join(t.t('import.nameSeparator'))
    const settingsDone = (settings: Settings): string => {
        const missing = settings.providers.filter(isApiKeyMissing).map((provider) => provider.name)
        return t.t('import.settingsDone') + (missing.length > 0 ? t.t('import.keysToEnter', { providers: names(missing) }) : '')
    }
    const results = state.results
    const busy = state.importing || state.exporting || state.choosingFile
    const replacingSettings = selected.includes('settings') && state.settingsBusy
    const stoppedAfter = (block: 'settings' | 'history' | 'vocabulary'): boolean => {
        if (!results) return false
        const order = ['settings', 'history', 'vocabulary'] as const
        return order.slice(order.indexOf(block) + 1).some((later) => results[later]?.status === 'not-run')
    }
    return (
        <div className="ui-group" data-backup-segment="import">
            <h4 className="ui-group-label">{t.t('import.title')}</h4>
            <div className="ui-card ui-card-padded stack">
                <FilePicker chooseLabel={t.t('import.choose')} rechooseLabel={t.t('import.rechoose')} emptyLabel={t.t('import.noFile')} busyLabel={t.t('import.reading')}
                    fileName={loaded?.name} failed={state.loadFailure !== undefined} busy={state.choosingFile} disabled={dirty || busy || state.settingsBusy}
                    scope={scope.identity} canStart={state.canStart} onFile={onFile} />
                <p className="hint">{t.t('import.hint')}</p>
                {state.loadFailure !== undefined ? <p className="alert" role="alert">{failureText(state.loadFailure, common, t.t('import.failed'))}</p> : null}
                {loaded ? (
                    <div className="backup-preview stack" role="group" aria-label={loaded.name} data-backup-summary onKeyDown={event => {
                        if (event.key === 'Escape' && state.canStart() && !busy) { event.preventDefault(); event.stopPropagation(); confirmation(false) }
                    }}>
                        <p><strong>{t.t('import.summaryTitle', { date: exportedAt(loaded.summary.exportedAt), version: loaded.summary.appVersion })}</strong></p>
                        {loaded.file.settings ? <p className="hint">{t.t(`import.summaryKeys.${loaded.summary.keys}`)}</p> : null}
                        {loaded.file.settings ? <label className="checkbox"><input type="checkbox" checked={state.importBlocks.settings} disabled={busy || state.settingsBusy} onChange={(event) => state.setImportBlock('settings', event.target.checked)} />{t.t('import.blockSettings')}</label> : null}
                        {state.keyImport ? <KeyImportFields state={state} keyImport={state.keyImport} busy={busy || state.settingsBusy} /> : null}
                        {loaded.file.history ? <label className="checkbox"><input type="checkbox" checked={state.importBlocks.history} disabled={busy} onChange={(event) => state.setImportBlock('history', event.target.checked)} />{t.t('import.blockHistory', { count: loaded.file.history.length })}</label> : null}
                        {loaded.file.vocabulary ? <label className="checkbox"><input type="checkbox" checked={state.importBlocks.vocabulary} disabled={busy} onChange={(event) => state.setImportBlock('vocabulary', event.target.checked)} />{t.t('import.blockVocabulary', { count: loaded.file.vocabulary.length })}</label> : null}
                        {selected.includes('settings') && !state.keysLocked && !results?.settings ? <>
                            {state.movedKeys.length > 0 ? <p className="alert" role="alert">{t.t('import.keysMoved', { providers: names(state.movedKeys) })}</p> : null}
                            {state.missingKeys.length > 0 ? <p className="notice" role="status">{t.t('import.keysMissing', { providers: names(state.missingKeys) })}</p> : null}
                        </> : null}
                        <div className="row">
                            {confirm ? (
                                <>
                                    <button type="button" className="primary" disabled={dirty || busy || replacingSettings} onClick={run}>{t.t('import.runNow')}</button>
                                    <button type="button" disabled={busy} onClick={() => { if (state.canStart()) confirmation(false) }}>{t.t('data.cancel')}</button>
                                </>
                            ) : (
                                <button type="button" className="primary" disabled={dirty || busy || replacingSettings || state.keysLocked || selected.length === 0} onClick={() => { if (state.canStart()) confirmation(true) }}>{state.importing ? t.t('import.importing', { done: state.importProgress?.done ?? 0, total: state.importProgress?.total ?? 0 }) : t.t('import.run')}</button>
                            )}
                            {dirty ? <span className="hint">{t.t('backup.saveFirst')}</span> : state.keysLocked ? <span className="hint">{t.t('import.unlockFirst')}</span> : null}
                        </div>
                    </div>
                ) : null}
                {results ? (
                    <div role="status"><ul className="stack" data-backup-results>
                        {results.settings && results.settings.status !== 'not-run' ? <li className={results.settings.status === 'failed' ? 'alert' : undefined}>{results.settings.status === 'done' ? settingsDone(results.settings.result) : ownFailureText('import', results.settings.failure, t, common)}{results.settings.status === 'failed' && stoppedAfter('settings') ? ` ${t.t('import.blockFailed')}` : ''}</li> : null}
                        {results.history && results.history.status !== 'not-run' ? <HistoryImportOutcome outcome={results.history} stopped={stoppedAfter('history')} /> : null}
                        {results.vocabulary && results.vocabulary.status !== 'not-run' ? <VocabularyImportOutcome outcome={results.vocabulary} /> : null}
                    </ul></div>
                ) : null}
            </div>
        </div>
    )
}

/** Unlocks the encrypted keys of the chosen file, or leaves them out. */
function KeyImportFields({ state, keyImport, busy }: { state: BackupState; keyImport: KeyImport; busy: boolean }) {
    const t = useMessages(optionsMessages)
    const [passphrase, setPassphrase] = useState('')
    const checkboxRef = useRef<HTMLInputElement>(null)
    const fieldRef = useRef<HTMLInputElement>(null)
    const { selected, status, count } = keyImport
    const wanted = selected && state.importBlocks.settings
    useGeneralExit(() => { setPassphrase('') })
    useEffect(() => {
        if (status === 'unlocked') setPassphrase('')
        // Unlocking disables the button and then removes the form; a user who moved on keeps their place.
        const target = status === 'unlocked' ? checkboxRef.current : status === 'failed' ? fieldRef.current : null
        if (document.activeElement === document.body && canFocusSettingsTarget(target)) target.focus()
    }, [status])
    return (
        <>
            <label className="checkbox"><input ref={checkboxRef} type="checkbox" checked={selected} disabled={busy || !state.importBlocks.settings} onChange={(event) => state.setImportKeys(event.target.checked)} />{t.t('import.blockKeys')}</label>
            {wanted && status === 'unlocked' ? <p className="hint backup-passphrase" role="status">{t.t('import.unlocked', { count })}</p> : null}
            {wanted && status !== 'unlocked' ? <form className="stack backup-passphrase" onSubmit={(event) => { event.preventDefault(); void state.unlockKeys(passphrase) }}>
                <label className="field">{t.t('import.passphrase')}<span className="input-action">
                    <input ref={fieldRef} type="password" autoComplete="off" value={passphrase} disabled={busy} onChange={(event) => setPassphrase(event.target.value)} />
                    <button type="submit" disabled={busy || status === 'unlocking' || !passphrase}>{t.t(status === 'unlocking' ? 'import.unlocking' : 'import.unlock')}</button>
                </span></label>
                {status === 'failed' ? <p className="alert" role="alert">{t.t('import.unlockFailed')}</p> : null}
            </form> : null}
        </>
    )
}

function HistoryImportOutcome({ outcome, stopped }: { outcome: BlockOutcome<HistoryImportResult>; stopped: boolean }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    if (outcome.status === 'not-run') return null
    const result = outcome.status === 'done' ? outcome.result : outcome.partial
    return (
        <li className={outcome.status === 'failed' ? 'alert' : undefined} role={outcome.status === 'failed' ? 'alert' : undefined} data-backup-history-result>
            {outcome.status === 'failed' ? <p>{failureText(outcome.failure, common, t.t('import.failed'))}{stopped ? ` ${t.t('import.blockFailed')}` : ''}</p> : null}
            {result ? <p>{t.t(outcome.status === 'done' ? 'import.historyDone' : 'import.historyCommitted', { ...result })}</p> : null}
            {result && result.overflow > 0 ? <p>{t.t('import.historyOverflow', { count: result.overflow })}</p> : null}
            {result && result.pruned > 0 ? <p>{t.t('import.historyPruned', { count: result.pruned })}</p> : null}
            {outcome.status === 'failed' && outcome.partial ? <p>{t.t('import.historyPartial')}</p> : null}
        </li>
    )
}

function VocabularyImportOutcome({ outcome }: { outcome: BlockOutcome<VocabularyImportResult> }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    if (outcome.status === 'not-run') return null
    const result = outcome.status === 'done' ? outcome.result : outcome.partial
    return (
        <li className={outcome.status === 'failed' ? 'alert' : undefined} role={outcome.status === 'failed' ? 'alert' : undefined} data-backup-vocabulary-result>
            {outcome.status === 'failed' ? <p>{failureText(outcome.failure, common, t.t('import.failed'))}</p> : null}
            {result ? <p>{t.t(outcome.status === 'done' ? 'import.vocabularyDone' : 'import.vocabularyCommitted', { ...result })}{result.overflow > 0 ? t.t('import.vocabularyFull', { count: result.overflow }) : ''}</p> : null}
            {outcome.status === 'failed' && outcome.partial ? <p>{t.t('import.vocabularyPartial')}</p> : null}
        </li>
    )
}
