import { MAX_VOCABULARY_ITEMS, type VocabularySettings } from '@limid/contracts'
import { useEffect, useRef, useState } from 'react'
import { failureText } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { optionsMessages } from '../../i18n/messages/options'
import { useMessages } from '../../i18n/react'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { useGeneralExit, useGeneralSection, type SettingsVisibleScope } from '../settings/general-section-context'
import { canFocusSettingsTarget } from '../settings/use-settings-focus'
import { useVocabularyCount } from './use-vocabulary-count'
import { SettingsRow } from '../settings/SettingsRow'
import { CheckboxSwitch } from '../../ui/CheckboxSwitch'
import { TrashIcon } from '../../ui/icons'

export function VocabularySettingsSection({ value, onChange, client }: { value: VocabularySettings; onChange: (value: VocabularySettings) => void; client: VocabularyClient }) {
    const t = useMessages(optionsMessages)
    const common = useMessages(commonMessages)
    const scope = useGeneralSection()
    const vocabulary = useVocabularyCount(client)
    const { state } = vocabulary
    const [confirm, setConfirm] = useState(false)
    const confirmRef = useRef(false)
    const confirmation = (next: boolean): void => { confirmRef.current = next; setConfirm(next) }
    const [cleared, setCleared] = useState(false)
    const [operating, setOperating] = useState(false)
    const [focusVersion, setFocusVersion] = useState(0)
    const firstCheckbox = useRef<HTMLInputElement>(null)
    const clearButton = useRef<HTMLButtonElement>(null)
    const confirmDelete = useRef<HTMLButtonElement>(null)
    const confirmGroup = useRef<HTMLDivElement>(null)
    const retryButton = useRef<HTMLButtonElement>(null)
    const confirmationFocus = useRef<SettingsVisibleScope | undefined>(undefined)
    const focusIntent = useRef<{ origin: Element | null; region: HTMLElement | null; visible: SettingsVisibleScope; outcome?: boolean } | undefined>(undefined)
    const operationBusy = useRef(false)
    const active = useRef(false)
    const lifecycle = useRef(0)
    const retireConfirmation = (): void => {
        confirmationFocus.current = undefined
        focusIntent.current = undefined
        confirmation(false)
    }
    useGeneralExit(retireConfirmation, () => { confirmationFocus.current = undefined; confirmation(false) })

    useEffect(() => {
        active.current = true
        const owner = ++lifecycle.current
        operationBusy.current = false
        setOperating(false)
        confirmationFocus.current = undefined
        confirmation(false)
        setCleared(false)
        const moved = (event: FocusEvent) => {
            const intent = focusIntent.current
            if (intent && event.target instanceof HTMLElement && event.target !== document.body
                && event.target !== intent.origin && !intent.region?.contains(event.target)) focusIntent.current = undefined
        }
        document.addEventListener('focusin', moved)
        return () => {
            document.removeEventListener('focusin', moved)
            if (lifecycle.current === owner) { active.current = false; lifecycle.current += 1 }
            focusIntent.current = undefined
            confirmationFocus.current = undefined
        }
    }, [client])
    useEffect(() => {
        const visible = confirmationFocus.current
        confirmationFocus.current = undefined
        if (!visible?.current()) return
        const target = confirm ? confirmDelete.current : clearButton.current
        if (canFocusSettingsTarget(target)) target.focus()
    }, [confirm])
    useEffect(() => {
        const intent = focusIntent.current
        if (intent?.outcome === undefined || state.loading || state.writing) return
        focusIntent.current = undefined
        if (!intent.visible.current()) return
        const focused = document.activeElement
        if (focused !== document.body && focused !== intent.origin && !intent.region?.contains(focused)) return
        if (state.error !== undefined) { if (canFocusSettingsTarget(retryButton.current)) retryButton.current.focus(); return }
        const target = intent.outcome ? clearButton.current : confirmDelete.current
        if (canFocusSettingsTarget(target)) target.focus()
        else if (canFocusSettingsTarget(firstCheckbox.current)) firstCheckbox.current.focus()
    }, [state.loading, state.writing, state.error, state.count, confirm, focusVersion])

    const clear = async (): Promise<void> => {
        if (!scope.canStart() || !confirmRef.current || !active.current || operationBusy.current || state.loading || state.writing || state.error !== undefined || !state.count) return
        const owner = lifecycle.current
        operationBusy.current = true
        setOperating(true)
        const intent: NonNullable<typeof focusIntent.current> = { origin: document.activeElement, region: confirmGroup.current, visible: scope }
        focusIntent.current = intent
        setCleared(false)
        const report = scope.beginOperation('vocabulary-clear')
        try {
            const success = await vocabulary.clear()
            if (!active.current || owner !== lifecycle.current) return
            if (success) { confirmation(false); setCleared(true) }
            report?.complete(success ? 'succeeded' : 'failed')
            if (focusIntent.current === intent) {
                intent.outcome = success
                setFocusVersion((version) => version + 1)
            }
        } finally {
            if (active.current && owner === lifecycle.current) { operationBusy.current = false; setOperating(false) }
        }
    }
    const cancelConfirmation = () => {
        if (!scope.canStart() || operationBusy.current || state.writing) return
        confirmationFocus.current = document.activeElement === document.body || confirmGroup.current?.contains(document.activeElement) === true ? scope : undefined
        confirmation(false)
    }

    return (
        <section className="ui-group settings-block" aria-label={t.t('vocabulary.label')} aria-busy={state.loading || state.writing || operating}>
            <h3 className="ui-group-label" data-settings-heading="vocabulary" tabIndex={-1}>{t.t('vocabulary.title')}</h3>
            <div className="ui-card">
                <SettingsRow label={t.t('vocabulary.dictionaryMode')} hint={t.t('vocabulary.dictionaryHint')} htmlFor="settings-dictionary-mode">
                    <CheckboxSwitch inputRef={firstCheckbox} id="settings-dictionary-mode" label={t.t('vocabulary.dictionaryMode')} checked={value.dictionaryMode} onChange={dictionaryMode => onChange({ ...value, dictionaryMode })} />
                </SettingsRow>
                <SettingsRow label={t.t('vocabulary.autoCollect')} hint={t.t('vocabulary.autoCollectHint', { saveWord: common.t('action.saveWord') })} htmlFor="settings-auto-collect">
                    <CheckboxSwitch id="settings-auto-collect" label={t.t('vocabulary.autoCollect')} checked={value.autoCollect} onChange={autoCollect => onChange({ ...value, autoCollect })} />
                </SettingsRow>
                <SettingsRow label={t.t('vocabulary.highlight')} hint={t.t('vocabulary.highlightHint')} htmlFor="settings-highlight-words">
                    <CheckboxSwitch id="settings-highlight-words" label={t.t('vocabulary.highlight')} checked={value.highlight} onChange={highlight => onChange({ ...value, highlight })} />
                </SettingsRow>
                <div className="card-footer stack">
                    <div className="records-summary">
                        {state.error === undefined ? <span className="hint">{state.loading ? common.t('action.loading') : state.count === undefined ? t.t('vocabulary.countUnavailable') : t.t('vocabulary.saved', { count: state.count, limit: MAX_VOCABULARY_ITEMS })}</span> : null}
                        {!confirm ? <button ref={clearButton} type="button" className="quiet danger" disabled={operating || state.loading || state.writing || state.error !== undefined || !state.count} onClick={() => { if (!scope.canStart()) return; confirmationFocus.current = scope; confirmation(true) }}><TrashIcon />{t.t('vocabulary.clear')}</button> : null}
                    </div>
                    {confirm ? <div ref={confirmGroup} className="notice stack history-settings-confirm" role="group" aria-label={t.t('vocabulary.confirmClear')} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelConfirmation() } }}>
                        <p>{t.t('vocabulary.confirmClear')}</p>
                        <div className="row">
                            <button ref={confirmDelete} type="button" className="danger" disabled={operating || state.loading || state.writing || state.error !== undefined || !state.count} onClick={() => void clear()}><TrashIcon />{t.t('vocabulary.deleteAll')}</button>
                            <button type="button" disabled={state.writing || operating} onClick={cancelConfirmation}>{common.t('action.keep')}</button>
                        </div>
                    </div> : null}
                    {state.error !== undefined ? <div className="alert" role="alert">{t.t('vocabulary.countUnavailable')} <button ref={retryButton} type="button" className="small" onClick={() => { if (scope.canStart()) void vocabulary.reload() }}>{common.t('action.retry')}</button></div> : null}
                    {state.operationError !== undefined ? <p className="alert" role="alert">{failureText(state.operationError, common, t.t('vocabulary.clearFailed'))}</p> : null}
                    {cleared ? <p className="hint" role="status">{t.t('vocabulary.cleared')}</p> : null}
                </div>
            </div>
        </section>
    )
}
