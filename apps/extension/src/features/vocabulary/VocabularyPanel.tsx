import { MAX_VOCABULARY_QUERY_LENGTH, type VocabularyItemV1 } from '@limid/contracts'
import { useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { failureText } from '../../i18n/describe-error'
import { formatRelativeTime } from '../../i18n/format-time'
import { languageName } from '../../i18n/language-names'
import { commonMessages } from '../../i18n/messages/common'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { SpeakButton } from '../../ui/buttons'
import { BookIcon, ChevronDownIcon, ChevronRightIcon, TrashIcon } from '../../ui/icons'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { ResultView } from '../translation/ResultView'
import { dictionaryMessages } from '../translation/dictionary-messages'
import { dictionaryRecordText } from '../translation/dictionary-view'
import { RecordIcon } from '../workbench/RecordIcon'
import { useRecordActions } from '../workbench/use-record-actions'
import { recordPreview, useRecordDetails, type RecordOpenScope } from '../workbench/use-record-details'
import { useVocabulary } from './use-vocabulary'
import { VocabularyReview } from './VocabularyReview'
import { VocabularyGeneration, type VocabularyGenerationProps } from './VocabularyGeneration'

const DESCRIPTION_PREVIEW = 200
export interface VocabularySettingsScope { signal: AbortSignal; current(): boolean }

export interface VocabularyPanelProps {
    client: VocabularyClient
    markdown?: boolean
    canOpen: boolean
    onOpen: (item: VocabularyItemV1, scope: RecordOpenScope) => void
    onListen?: (item: VocabularyItemV1) => void
    speakingId?: string
    onStopListening?: (id?: string) => void
    onOpenSettings: () => void
    onOpenVocabularySettings: (trigger: HTMLButtonElement, scope: VocabularySettingsScope) => void
    settingsStatus?: 'opening' | 'busy' | 'failed' | undefined
    now?: () => number
    generation?: Omit<VocabularyGenerationProps, 'client' | 'onActiveChange' | 'onOpenSettings'>
}

function sameSavedWord(before: VocabularyItemV1, after: VocabularyItemV1): boolean {
    return before.term === after.term && before.description === after.description
        && before.sourceLanguage === after.sourceLanguage && before.targetLanguage === after.targetLanguage
}

/** Spellings listed more than once: only their rows need the language to be told apart. */
function sharedSpellings(items: readonly VocabularyItemV1[]): ReadonlySet<string> {
    const seen = new Set<string>(), shared = new Set<string>()
    for (const { term } of items) {
        const spelling = term.toLowerCase()
        if (seen.has(spelling)) shared.add(spelling)
        seen.add(spelling)
    }
    return shared
}

export function VocabularyPanel({
    client, markdown = true, canOpen, onOpen, onListen, onStopListening, speakingId, onOpenSettings,
    now = Date.now, generation, onOpenVocabularySettings, settingsStatus,
}: VocabularyPanelProps) {
    const common = useMessages(commonMessages)
    const panel = useMessages(sidepanelMessages)
    const dictionary = useMessages(dictionaryMessages)
    const vocabulary = useVocabulary(client)
    const { state } = vocabulary
    const actions = useRecordActions(client, state)
    const searchInput = useRef<HTMLInputElement>(null)
    const reviewButton = useRef<HTMLButtonElement>(null)
    const rows = useRef(new Map<string, HTMLLIElement>())
    const detailId = useId()
    const details = useRecordDetails(client, vocabulary.getItems, sameSavedWord, id =>
        rows.current.get(id)?.querySelector<HTMLButtonElement>('.record-disclosure') ?? (actions.ownsFocus() ? null : searchInput.current))
    const [mode, setMode] = useState<'browse' | 'review' | 'generate'>('browse')
    const modeRef = useRef(mode)
    const focusList = useRef(false)
    const disabled = state.writing || actions.operating || state.error !== undefined
    const shared = useMemo(() => sharedSpellings(state.items), [state.items])
    const changeMode = (next: typeof mode): void => { modeRef.current = next; setMode(next) }
    const settingsAvailable = mode === 'browse' && !state.loading && !state.writing && !state.truncated && !state.items.length && state.error === undefined && !state.query.trim()
    const settingsAvailableRef = useRef(settingsAvailable)
    settingsAvailableRef.current = settingsAvailable
    const settingsLifetime = useRef<AbortController | undefined>(undefined)
    useLayoutEffect(() => {
        if (!settingsAvailable) return
        const lifetime = new AbortController()
        settingsLifetime.current = lifetime
        return () => { lifetime.abort(); if (settingsLifetime.current === lifetime) settingsLifetime.current = undefined }
    }, [client, settingsAvailable])

    useLayoutEffect(() => {
        modeRef.current = 'browse'
        setMode('browse')
    }, [client])
    useLayoutEffect(() => {
        if (mode !== 'review' && speakingId && (mode === 'generate' || !state.items.some(item => item.id === speakingId))) onStopListening?.(speakingId)
        if (mode !== 'browse' || !focusList.current) return
        focusList.current = false
        if (document.activeElement !== document.body) return
        const target = reviewButton.current && !reviewButton.current.disabled ? reviewButton.current : searchInput.current
        target?.focus()
    }, [mode, speakingId, onStopListening, state.items])

    const enterLearning = (next: 'review' | 'generate'): boolean => {
        if (modeRef.current !== 'browse') return false
        details.close()
        actions.dismiss()
        onStopListening?.()
        changeMode(next)
        return true
    }
    const exitReview = (): void => {
        focusList.current = document.activeElement === document.body || !!document.activeElement?.closest('.vocabulary-review')
        changeMode('browse')
        void vocabulary.reload()
    }
    const forget = (event: MouseEvent<HTMLButtonElement>, item: VocabularyItemV1): void => {
        const origin = event.currentTarget
        if (!details.capture(item, origin)) return
        const index = state.items.findIndex(row => row.id === item.id)
        const next = state.items[index + 1]?.id
        const previous = state.items[index - 1]?.id
        const disclosure = (id: string | undefined) => id ? rows.current.get(id)?.querySelector<HTMLButtonElement>('.record-disclosure') : undefined
        details.invalidate()
        void actions.run(origin, () => vocabulary.forget(item.id), success =>
            (!success && origin.isConnected ? origin : disclosure(item.id)) ?? disclosure(next) ?? disclosure(previous) ?? searchInput.current)
    }

    if (mode === 'review') return <VocabularyReview client={client} markdown={markdown} onExit={exitReview} onListen={onListen} onStopListening={onStopListening} speakingId={speakingId} />

    return (
        <section className="vocabulary-panel record-panel" aria-label={panel.t('vocabulary.label')} aria-busy={state.loading || state.writing} onKeyDown={event => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !(actions.confirmClear || details.id)) return
            event.preventDefault()
            event.stopPropagation()
            if (actions.confirmClear) actions.cancelClear()
            else details.close(true)
        }}>
            <div className="record-toolbar" hidden={mode === 'generate'}>
                <label className="record-search"><RecordIcon name="search" />
                    <input ref={searchInput} type="search" maxLength={MAX_VOCABULARY_QUERY_LENGTH} aria-label={panel.t('vocabulary.search')} placeholder={panel.t('vocabulary.searchPlaceholder')} value={state.query} onChange={event => {
                        details.close()
                        actions.dismiss()
                        onStopListening?.()
                        vocabulary.search(event.target.value)
                    }} />
                </label>
            </div>
            <div className="record-summary vocabulary-summary">
                <div className="vocabulary-browse-summary" hidden={mode === 'generate'}><span role="status">{state.count === undefined ? null : panel.t('vocabulary.count', { count: state.count })}</span>
                    <button ref={reviewButton} type="button" className="quiet small review-entry" disabled={disabled || !state.count || mode === 'generate'} onClick={() => enterLearning('review')}><BookIcon />{panel.t('review.start')}</button>
                </div>
                {generation ? <VocabularyGeneration {...generation} client={client} onOpenSettings={onOpenSettings} onActiveChange={active => {
                    if (active) return enterLearning('generate')
                    if (modeRef.current === 'generate') changeMode('browse')
                    return true
                }} /> : null}
            </div>
            <div className="vocabulary-browse record-scroll" hidden={mode === 'generate'} tabIndex={0} role="region" aria-label={panel.t('vocabulary.label')}>
            {state.operationError !== undefined ? <div className="alert" role="alert">{failureText(state.operationError.reason, common, panel.t(state.operationError.kind === 'forget' ? 'vocabulary.deleteFailed' : 'vocabulary.clearFailed'))}</div> : null}
            {state.error !== undefined ? <div className="alert" role="alert">{failureText(state.error, common, panel.t('vocabulary.loadFailed'))} <button ref={actions.retryButton} type="button" className="small" onClick={() => void vocabulary.reload()}>{common.t('action.retry')}</button></div> : null}
            {state.loading ? <p className="hint record-status" role="status">{common.t('action.loading')}</p> : null}
            {!state.loading && !state.writing && !state.truncated && !state.items.length && state.error === undefined ? <p className="empty-inline">{state.query.trim() ? panel.t('vocabulary.noMatches') : panel.t('vocabulary.empty')} {state.query.trim() ? null : <button type="button" className="link" disabled={settingsStatus === 'opening'} aria-busy={settingsStatus === 'opening'} onClick={event => {
                const lifetime = settingsLifetime.current
                if (lifetime && !lifetime.signal.aborted) onOpenVocabularySettings(event.currentTarget, { signal: lifetime.signal,
                    current: () => settingsLifetime.current === lifetime && !lifetime.signal.aborted && settingsAvailableRef.current && modeRef.current === 'browse' })
            }}>{panel.t('vocabulary.settings')}</button>}</p> : null}
            {settingsStatus && settingsStatus !== 'opening' ? <p className="hint" role="status">{panel.t(`vocabulary.settings.${settingsStatus}`)}</p> : null}
            <ul className="vocabulary-list record-list">
                {state.items.map(item => {
                    const open = details.id === item.id
                    const id = detailId + '-' + item.id
                    const speaking = speakingId === item.id
                    const language = shared.has(item.term.toLowerCase()) ? ` · ${languageName(item.sourceLanguage, common.locale)}` : ''
                    const name = item.term + language
                    const listenLabel = panel.t(speaking ? 'vocabulary.stopReading' : 'vocabulary.listenTo', { text: name })
                    const disclosureLabel = panel.t(open ? 'record.hideDetails' : 'record.showDetails', { text: name })
                    const time = new Date(item.updatedAt)
                    const displayDescription = dictionaryRecordText(item.description, dictionary.t('word'))
                    return <li key={item.id} className="vocabulary-item record-item" data-vocabulary-id={item.id} ref={node => { if (node) rows.current.set(item.id, node); else rows.current.delete(item.id) }}>
                        <div className="record-row">
                            <button type="button" className="quiet record-toggle record-disclosure" aria-expanded={open} aria-controls={id} aria-label={disclosureLabel} title={disclosureLabel} onClick={event => details.toggle(event, item)}>
                                {open ? <ChevronDownIcon /> : <ChevronRightIcon />}<span className="record-preview"><span className="vocabulary-term">{item.term}{language ? <span className="vocabulary-language">{language}</span> : null}</span>{item.description ? <span className="vocabulary-description">{recordPreview(displayDescription.trim(), DESCRIPTION_PREVIEW)}</span> : null}</span>
                            </button>
                            {onListen ? <SpeakButton speaking={speaking} className="quiet icon-button" disabled={disabled || mode === 'generate'} aria-label={listenLabel} title={listenLabel} onClick={() => {
                                const live = vocabulary.getItems().find(row => row.id === item.id)
                                if (modeRef.current === 'browse' && live) onListen(live)
                            }} /> : null}
                        </div>
                        <div id={id} className="record-details" hidden={!open} onFocus={details.focusEntered} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) details.focusLeft() }}>
                            {open ? <>
                                <div className="record-meta">
                                    <span className="badge">{panel.t('vocabulary.languages', { source: languageName(item.sourceLanguage, common.locale), target: languageName(item.targetLanguage, common.locale) })}</span>
                                    <span>{item.reviewCount === 0 ? panel.t('vocabulary.notReviewed') : panel.t('vocabulary.reviewed', { count: item.reviewCount })}</span>
                                    {Number.isFinite(time.getTime()) ? <time dateTime={time.toISOString()}>{formatRelativeTime(item.updatedAt, now(), common)}</time> : <span>{panel.t('record.dateUnavailable')}</span>}
                                </div>
                                <div className="record-content vocabulary-explanation">
                                    <h3>{panel.t('review.answer')}</h3>
                                    {item.description ? <ResultView text={displayDescription} status="completed" markdown={markdown} /> : <p className="hint">{panel.t('review.noDescription')}</p>}
                                </div>
                                <div className="record-actions row">
                                    <button type="button" className="quiet small record-open" disabled={!canOpen || disabled || mode === 'generate'} onClick={event => {
                                        if (!canOpen || actions.isBusy()) return
                                        const scope = details.capture(item, event.currentTarget)
                                        if (scope && modeRef.current === 'browse') { actions.dismiss(); onOpen(item, scope) }
                                    }}><BookIcon />{panel.t('record.open')}</button>
                                    <button type="button" className="quiet small danger" disabled={disabled} onClick={event => forget(event, item)}><TrashIcon />{common.t('action.delete')}</button>
                                </div>
                            </> : null}
                        </div>
                    </li>
                })}
            </ul>
            {state.truncated ? <p className="hint record-status" role="status">{panel.t('vocabulary.truncated')}</p> : null}
            <div className="record-list-end">
            {state.nextCursor ? <button type="button" className="quiet align-start" disabled={state.loading || disabled} onClick={vocabulary.loadMore}>{state.loading ? common.t('action.loading') : common.t('action.loadMore')}</button> : null}
            <div className="record-management">
                {actions.confirmClear ? <div ref={actions.clearGroup} className="history-clear-confirm" role="group" aria-label={panel.t('vocabulary.confirmClear')}>
                    <p>{panel.t('vocabulary.confirmClear')}</p>
                    <div className="row">
                        <button ref={actions.confirmButton} type="button" className="small danger" disabled={disabled || !state.count} onClick={event => {
                            details.invalidate()
                            void actions.run(event.currentTarget, vocabulary.clear, success => success ? searchInput.current : actions.confirmButton.current, true)
                        }}><TrashIcon />{panel.t('vocabulary.deleteAll')}</button>
                        <button type="button" className="small" disabled={state.writing || actions.operating} onClick={actions.cancelClear}>{common.t('action.keep')}</button>
                    </div>
                </div> : <button ref={actions.clearButton} type="button" className="quiet danger" disabled={disabled || !state.count} onClick={() => { details.invalidate(); actions.showClear() }}><TrashIcon />{common.t('action.clearAll')}</button>}
            </div>
            </div>
            </div>
        </section>
    )
}
