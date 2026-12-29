import { HISTORY_SCAN_LIMIT, MAX_HISTORY_QUERY_LENGTH, type HistoryItemV1 } from '@limid/contracts'
import { useId, useMemo, useRef, useState, type MouseEvent } from 'react'
import { displayHistoryActionName } from '../../i18n/action-names'
import { failureText } from '../../i18n/describe-error'
import { languageName } from '../../i18n/language-names'
import { commonMessages } from '../../i18n/messages/common'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { SaveButton } from '../../ui/buttons'
import { BookIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, TrashIcon } from '../../ui/icons'
import type { HistoryClient } from '../../platform/chrome/runtime/history-client'
import { sameTask } from '../workbench/navigation'
import { RecordIcon } from '../workbench/RecordIcon'
import { useRecordActions } from '../workbench/use-record-actions'
import { recordPreview, useRecordDetails, type RecordOpenScope } from '../workbench/use-record-details'
import { historyCalendar } from './history-calendar'
import { useHistory } from './use-history'
import { dictionaryMessages } from '../translation/dictionary-messages'
import { dictionaryRecordText, dictionaryView } from '../translation/dictionary-view'
import { isMarkdownOutput } from '../translation/output-rendering'
import { ResultView } from '../translation/ResultView'

export interface HistoryPanelProps {
    client: HistoryClient
    enabled: boolean
    markdown: boolean
    canOpen: boolean
    onOpen: (item: HistoryItemV1, scope: RecordOpenScope) => void
    onOpenSettings: () => void
    now?: () => number
}

function sameSavedHistory(before: HistoryItemV1, after: HistoryItemV1): boolean {
    return sameTask(before, after) && before.result === after.result
        && before.outputRenderingFormat === after.outputRenderingFormat && before.resultTruncated === after.resultTruncated
        && before.usage?.inputTokens === after.usage?.inputTokens && before.usage?.outputTokens === after.usage?.outputTokens
}

export function HistoryPanel({ client, enabled, markdown, canOpen, onOpen, onOpenSettings, now = Date.now }: HistoryPanelProps) {
    const common = useMessages(commonMessages)
    const panel = useMessages(sidepanelMessages)
    const dictionary = useMessages(dictionaryMessages)
    const history = useHistory(client)
    const { state } = history
    const actions = useRecordActions(client, state)
    const searchInput = useRef<HTMLInputElement>(null)
    const favoriteFilter = useRef<HTMLInputElement>(null)
    const rows = useRef(new Map<string, HTMLLIElement>())
    const detailId = useId()
    const details = useRecordDetails(client, history.getItems, sameSavedHistory, id =>
        rows.current.get(id)?.querySelector<HTMLButtonElement>('.record-disclosure') ?? (actions.ownsFocus() ? null : searchInput.current))
    const copyTicket = useRef<object | undefined>(undefined)
    const [feedback, setFeedback] = useState<{ scope: RecordOpenScope; kind: 'copied' | 'failed' }>()
    const disabled = state.loading || state.writing || actions.operating || state.error !== undefined
    const starred = state.filter === 'favorites'
    const date = useMemo(() => new Intl.DateTimeFormat(panel.locale, { dateStyle: 'medium' }), [panel.locale])
    const dateTime = useMemo(() => new Intl.DateTimeFormat(panel.locale, { dateStyle: 'medium', timeStyle: 'short' }), [panel.locale])
    const count = state.count !== undefined && state.favoriteCount !== undefined ? panel.t('history.count', { count: state.count, favoriteCount: state.favoriteCount }) : undefined
    const empty = state.query.trim() ? panel.t('history.noMatches') : starred && state.count !== 0 ? panel.t('history.noFavorites') : panel.t('history.empty')

    const retire = (): void => { details.close(); actions.dismiss() }
    const copy = async (scope: RecordOpenScope, value: string): Promise<void> => {
        const ticket = {}
        copyTicket.current = ticket
        setFeedback(undefined)
        let kind: 'copied' | 'failed'
        try { await navigator.clipboard.writeText(value); kind = 'copied' }
        catch { kind = 'failed' }
        if (copyTicket.current === ticket && scope.current()) setFeedback({ scope, kind })
    }
    const modify = (event: MouseEvent<HTMLButtonElement>, item: HistoryItemV1, kind: 'star' | 'delete'): void => {
        const origin = event.currentTarget
        if (kind === 'delete' ? !details.capture(item, origin) : !history.getItems().some(row => row.id === item.id)) return
        const index = state.items.findIndex(row => row.id === item.id)
        const next = state.items[index + 1]?.id
        const previous = state.items[index - 1]?.id
        const selector = kind === 'star' ? '.history-star' : '.record-disclosure'
        const rowButton = (id: string | undefined) => id ? rows.current.get(id)?.querySelector<HTMLButtonElement>(selector) : undefined
        if (kind === 'delete') details.invalidate()
        void actions.run(
            origin,
            () => kind === 'star' ? history.setFavorite(item.id, !item.favorite) : history.remove(item.id),
            success => (!success && origin.isConnected ? origin : rowButton(item.id)) ?? rowButton(next) ?? rowButton(previous)
                ?? (starred && kind === 'star' ? favoriteFilter.current : searchInput.current),
        )
    }

    return (
        <section className="history-panel record-panel" aria-label={panel.t('history.label')} aria-busy={state.loading || state.writing} onKeyDown={event => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !(actions.confirmClear || details.id)) return
            event.preventDefault()
            event.stopPropagation()
            if (actions.confirmClear) actions.cancelClear()
            else details.close(true)
        }}>
            <div className="record-toolbar">
                <label className="record-search"><RecordIcon name="search" />
                    <input ref={searchInput} type="search" maxLength={MAX_HISTORY_QUERY_LENGTH} aria-label={panel.t('history.search')} placeholder={panel.t('history.searchPlaceholder')} value={state.query} onChange={event => { retire(); history.search(event.target.value) }} />
                </label>
                <div className="history-filter-row"><label className="record-filter"><input ref={favoriteFilter} type="checkbox" checked={starred} onChange={event => { retire(); history.setFilter(event.currentTarget.checked ? 'favorites' : 'all') }} />{panel.t('history.favorites')}</label>
                    {count ? <div className="record-summary"><span role="status">{count}</span></div> : null}
                </div>
            </div>
            <div className="record-scroll" tabIndex={0} role="region" aria-label={panel.t('history.label')}>
            {!enabled ? <p className="hint">{panel.t('history.off')} <button type="button" className="link" onClick={onOpenSettings}>{common.t('action.openSettings')}</button></p> : null}
            {state.operationError !== undefined ? <div className="alert" role="alert">{failureText(state.operationError, common, panel.t('history.updateFailed'))}</div> : null}
            {state.error !== undefined ? <div className="alert" role="alert">{failureText(state.error, common, panel.t('history.loadFailed'))} <button ref={actions.retryButton} type="button" className="small" onClick={() => void history.reload()}>{common.t('action.retry')}</button></div> : null}
            {state.loading ? <p className="hint record-status" role="status">{common.t('action.loading')}</p> : null}
            {!state.loading && !state.writing && !state.truncated && !state.items.length && state.error === undefined ? <p className="empty-inline">{empty}</p> : null}
            {[...historyCalendar(state.items, now())].map(group => (
                <div key={group.day} className="history-day">
                    <h2>{group.relative ? panel.t(`history.${group.relative}`) : Number.isFinite(group.day) ? date.format(group.day) : panel.t('record.dateUnavailable')}</h2>
                    <ul className="history-list record-list">
                        {group.items.map(item => {
                            const open = details.id === item.id
                            const id = detailId + '-' + item.id
                            const contextualLabel = item.contextualLookup ? panel.t('history.contextLookup', { term: item.text.slice(item.contextualLookup.start, item.contextualLookup.end) }) : undefined
                            const label = recordPreview(item.text, 80)
                            const starLabel = panel.t(item.favorite ? 'history.unstarEntry' : 'history.starEntry', { text: contextualLabel ?? label })
                            const disclosureLabel = panel.t(open ? 'record.hideDetails' : 'record.showDetails', { text: label })
                            const copyStatus = open && feedback?.scope.current() ? feedback.kind : undefined
                            const time = new Date(item.updatedAt)
                            const displayResult = dictionaryRecordText(item.result, dictionary.t('word'))
                            return <li key={item.id} className="history-item record-item" data-surface={item.surface} data-history-id={item.id} ref={node => { if (node) rows.current.set(item.id, node); else rows.current.delete(item.id) }}>
                                <div className="record-row">
                                    <button type="button" className="quiet record-toggle record-disclosure" aria-expanded={open} aria-controls={id} aria-label={disclosureLabel} title={disclosureLabel} onClick={event => details.toggle(event, item)}>
                                        {open ? <ChevronDownIcon /> : <ChevronRightIcon />}<span className="record-preview"><span className="history-text">{recordPreview(item.text, 240)}</span><span className="history-result">{recordPreview(displayResult, 240)}</span></span>
                                    </button>
                                    <SaveButton saved={item.favorite} className="quiet icon-button history-star" aria-label={starLabel} title={starLabel} disabled={disabled} onClick={event => modify(event, item, 'star')} />
                                </div>
                                <div id={id} className="record-details" hidden={!open} onFocus={details.focusEntered} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) details.focusLeft() }}>
                                    {open ? <>
                                        <div className="record-meta">
                                            <span className="badge">{displayHistoryActionName(item, panel.locale)}</span>
                                            <span className="badge history-output-format">{panel.t(`history.format.${item.outputRenderingFormat}`)}</span>
                                            <span>{languageName(item.sourceLanguage, panel.locale)} → {languageName(item.targetLanguage, panel.locale)}</span>
                                            <span>{item.providerName} · {item.modelId}</span>
                                            {Number.isFinite(time.getTime()) ? <time dateTime={time.toISOString()}>{dateTime.format(time)}</time> : <span>{panel.t('record.dateUnavailable')}</span>}
                                            {contextualLabel ? <span className="badge history-context-lookup">{contextualLabel}</span> : null}
                                            {item.wordLookup === 'details' ? <span className="badge">{panel.t('history.dictionary')}</span> : null}
                                            {item.resultTruncated ? <span>{panel.t('history.resultTruncated')}</span> : null}
                                        </div>
                                        <div className="record-content"><h3>{panel.t('history.original')}</h3><p className="history-original-full">{item.text}</p></div>
                                        <div className="record-content"><h3>{panel.t('history.translation')}</h3>
                                            {/* A dictionary entry is written as Markdown paragraphs, so its plain text has a blank line after almost every line. */}
                                            {dictionaryView(item.result, true)
                                                ? <div className="history-result-full"><ResultView text={displayResult} status="completed" markdown={isMarkdownOutput(item.outputRenderingFormat, markdown)} /></div>
                                                : <p className="history-result-full">{displayResult}</p>}
                                        </div>
                                        <div className="row record-actions">
                                            <button type="button" className="quiet small" onClick={event => { const scope = details.capture(item, event.currentTarget); if (scope) void copy(scope, item.result) }}><CopyIcon />{panel.t('history.copyResult')}</button>
                                            <button type="button" className="quiet small record-open" disabled={!canOpen || state.writing || actions.operating} onClick={event => {
                                                if (!canOpen || actions.isBusy()) return
                                                const scope = details.capture(item, event.currentTarget)
                                                if (scope) { actions.dismiss(); onOpen(item, scope) }
                                            }}><BookIcon />{panel.t('record.open')}</button>
                                            <button type="button" className="quiet small danger" disabled={disabled} onClick={event => modify(event, item, 'delete')}><TrashIcon />{common.t('action.delete')}</button>
                                        </div>
                                        {copyStatus === 'copied' ? <p className="hint" role="status">{common.t('action.copied')}</p> : null}
                                        {copyStatus === 'failed' ? <p className="alert" role="alert">{panel.t('history.copyUnavailable')}</p> : null}
                                    </> : null}
                                </div>
                            </li>
                        })}
                    </ul>
                </div>
            ))}
            {state.truncated ? <p className="hint record-status" role="status">{panel.t('history.truncated', { count: HISTORY_SCAN_LIMIT.toLocaleString(common.locale) })}</p> : null}
            <div className="record-list-end">
            {state.nextCursor ? <button type="button" className="quiet align-start" disabled={disabled} onClick={history.loadMore}>{state.loading ? common.t('action.loading') : common.t('action.loadMore')}</button> : null}
            <div className="record-management">
                {actions.confirmClear ? <div ref={actions.clearGroup} className="history-clear-confirm" role="group" aria-label={panel.t('history.confirmClear')}>
                    <p>{panel.t('history.confirmClear')}</p>
                    <div className="row">
                        <button ref={actions.confirmButton} type="button" className="small danger" disabled={disabled || !state.count} onClick={event => { details.invalidate(); void actions.run(event.currentTarget, history.clear, success => success ? searchInput.current : actions.confirmButton.current, true) }}><TrashIcon />{panel.t('history.deleteAll')}</button>
                        <button type="button" className="small" disabled={state.writing || actions.operating} onClick={actions.cancelClear}>{common.t('action.keep')}</button>
                    </div>
                </div> : <button ref={actions.clearButton} type="button" className="quiet danger" disabled={disabled || !state.count} onClick={() => { details.invalidate(); actions.showClear() }}><TrashIcon />{panel.t('history.clearAll')}</button>}
            </div>
            </div>
            </div>
        </section>
    )
}
