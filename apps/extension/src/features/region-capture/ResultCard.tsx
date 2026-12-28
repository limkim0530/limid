import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, type AutoTargets, type PublicError } from '@limid/contracts'
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import { regionCaptureMessages } from '../../i18n/messages/region-capture'
import { useMessages } from '../../i18n/react'
import { CheckIcon, CloseIcon, CopyIcon, PanelIcon, RefreshIcon, StopIcon, WriteIcon } from '../../ui/icons'
import { CardError, CardRecovery } from '../translation/CardFailure'
import type { PageModel } from '../translation/page-model'
import { PageModelNote } from '../translation/PageModelNote'
import { cardDirection } from '../translation/ResultLanguage'
import { TargetLanguageMenu } from '../translation/TargetLanguageMenu'
import type { TranslationViewState } from '../translation/use-translation'

export type ResultView = Pick<TranslationViewState, 'status' | 'text' | 'language' | 'input' | 'error'>

export interface ResultCardProps {
    ref: Ref<HTMLElement>
    style: CSSProperties
    /** The card stands in the lower half of the page: menus open upward. */
    menuAbove: boolean
    /** Recognition is still running or ended without text: the card is its title bar, this line and what to do about it. */
    status: ReactNode
    actions: ReactNode
    /** Names the model that has read `source`. */
    readBy: string | undefined
    source: string
    /** The translation of `source`; undefined before the first request of this round. */
    view: ResultView | undefined
    /** The site's own model, when it handles `view`. */
    pageModel: PageModel | undefined
    notice: PublicError | undefined
    /** The languages of automatic translation in effect for `view`. */
    pair: AutoTargets | undefined
    handing: boolean
    onTranslate: (text: string, refresh: boolean) => void
    onTarget: (language: string) => void
    onStop: () => void
    onOpenPanel: (text: string) => void
    onOpenOptions: () => void
    onClose: () => void
    writeText: (text: string) => Promise<void>
}

type CopyTarget = 'source' | 'translation'

/**
 * Recognition result. Same shell, order and controls as the standard selection card (`QuickCardShell`): title bar,
 * original with its tools, translation with its tools. The App remounts it per round.
 */
export function ResultCard({ ref, style, menuAbove, status, actions, readBy, source, view, pageModel, notice, pair, handing, onTranslate, onTarget, onStop, onOpenPanel, onOpenOptions, onClose, writeText }: ResultCardProps) {
    const t = useMessages(regionCaptureMessages)
    const common = useMessages(commonMessages)
    // Undefined while reading; the text under edit otherwise. Leaving without Translate restores the original.
    const [draft, setDraft] = useState<string>()
    const [copied, setCopied] = useState<{ target: CopyTarget; ok: boolean }>()
    const editor = useRef<HTMLTextAreaElement>(null), edit = useRef<HTMLButtonElement>(null)
    const editing = draft !== undefined
    const [targetOpen, setTargetOpen] = useState(false)
    const targetButton = useRef<HTMLButtonElement>(null)
    const wasEditing = useRef(false)
    useLayoutEffect(() => {
        if (editing) {
            editor.current?.focus()
            editor.current?.setSelectionRange(editor.current.value.length, editor.current.value.length)
        } else if (wasEditing.current) edit.current?.focus()
        wasEditing.current = editing
    }, [editing])

    const ready = status === undefined
    const busy = view?.status === 'connecting' || view?.status === 'streaming'
    const canSubmit = !handing && !!draft?.trim() && countCodePoints(draft) <= MAX_TRANSLATION_TEXT_CODE_POINTS
    const submit = (): void => {
        if (draft === undefined || !canSubmit) return
        setDraft(undefined)
        setCopied(undefined)
        onTranslate(draft, false)
    }
    const latestCopy = useRef(0)
    const copy = (target: CopyTarget): void => {
        const token = ++latestCopy.current
        void writeText(target === 'source' ? source : view?.text ?? '').then(() => true, () => false)
            .then((ok) => { if (token === latestCopy.current) setCopied({ target, ok }) })
    }
    const copyButton = (target: CopyTarget): ReactNode => {
        const done = copied?.ok === true && copied.target === target
        const title = t.t(target === 'source' ? 'action.copySource' : 'action.copyTranslation')
        return <button type="button" className="ai-btn ai-btn--icon" aria-label={done ? common.t('action.copied') : title} title={title} onClick={() => copy(target)}>{done ? <CheckIcon /> : <CopyIcon />}</button>
    }

    const to = view?.language?.targetLanguage ?? view?.input?.targetLanguage
    const from = view?.language?.sourceLanguage ?? view?.input?.sourceLanguage ?? 'auto'
    const choice = view?.input?.targetLanguage
    const direction = cardDirection(from, to ?? 'auto', view?.language?.sourceKind, common)
    const needsSetup = view?.error?.code === 'CONFIG_INVALID' || notice?.code === 'CONFIG_INVALID'
    const retryable = !busy && view?.status !== 'completed' && view?.error?.code !== 'CONTENT_BLOCKED'
    const again = (): void => { setCopied(undefined); onTranslate(source, true) }

    return <section ref={ref} className="ai-card region-card" aria-label={t.t('card.title')} style={style} data-menu-above={menuAbove ? '' : undefined} onKeyDown={(event) => {
        // Esc leaves only the editor; elsewhere it reaches the window listener and closes the overlay.
        if (event.key !== 'Escape' || !editing || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        setDraft(undefined)
    }}>
        <div className="ai-card__header">
            {to && choice && pair ? <div className="ai-card__languages">
                <span className="ai-card__direction result-language" title={direction.hint} data-target-language={to} data-source-kind={view?.language?.sourceKind}>
                    <span className="ai-card__from">{direction.source} → </span>
                    <TargetLanguageMenu trigger={targetButton} open={targetOpen} disabled={handing || editing} choice={choice} target={to} pair={pair} onOpen={setTargetOpen}
                        onChoose={(language) => { setCopied(undefined); onTarget(language) }} />
                </span>
            </div> : <span className="region-card__title">{t.t('card.title')}</span>}
            <span className="ai-card__header-actions">
                {ready ? <button type="button" className="ai-btn ai-btn--icon" disabled={handing || !(draft ?? source).trim()} aria-label={t.t('action.openPanel')} title={t.t('action.openPanelHint')}
                    onClick={() => onOpenPanel(draft ?? source)}><PanelIcon /></button> : null}
                <button type="button" className="ai-btn ai-btn--icon" aria-label={common.t('action.close')} title={common.t('action.close')} onClick={onClose}><CloseIcon /></button>
            </span>
        </div>
        {ready ? <>
            <div className="ai-card__body">
                {readBy ? <p className="ai-card__muted ai-card__site-model region-card__read-by" title={readBy}>{readBy}</p> : null}
                <div className="ai-card__controls">
                    {editing ? <>
                        <textarea ref={editor} className="ai-card__source-text region-card__editor" aria-label={t.t('card.source')} rows={3} value={draft} disabled={handing}
                            onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
                                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); submit() }
                            }} />
                        <div className="ai-card__actions region-card__edit-actions">
                            <span className="ai-card__spacer" />
                            <button type="button" className="ai-btn" onClick={() => setDraft(undefined)}>{t.t('action.cancel')}</button>
                            <button type="button" className="ai-btn ai-btn--primary" disabled={!canSubmit} title="Ctrl/Cmd + Enter" onClick={submit}>{t.t('action.translate')}</button>
                        </div>
                    </> : <>
                        <div className="ai-card__source-text" tabIndex={0} role="group" aria-label={t.t('card.source')}>{source}</div>
                        <div className="ai-card__actions ai-card__original-tools">
                            {copyButton('source')}
                            <button ref={edit} type="button" className="ai-btn ai-btn--icon" disabled={handing} aria-label={t.t('action.edit')} title={t.t('action.edit')}
                                onClick={() => { setCopied(undefined); setDraft(source) }}><WriteIcon /></button>
                        </div>
                    </>}
                </div>
                <div className="ai-card__reading" role="region" aria-label={t.t('card.translation')} tabIndex={0}>
                    <div className="ai-card__result" aria-live="polite" aria-busy={busy}>
                        {view?.text ? <div className="ai-card__text"><span className="plain">{view.text}</span></div>
                            : busy ? <p className="ai-card__muted ai-card__waiting">{common.t('status.waitingForProvider')}</p> : null}
                    </div>
                    <div className="ai-card__feedback">
                        {view?.status === 'cancelled' ? <p className="ai-card__muted" role="status">{common.t('status.stopped')}</p> : null}
                        {copied?.ok === false ? <p className="ai-card__muted" role="status">{t.t('action.copyFailed')}</p> : null}
                        {view?.error ? <CardError error={view.error} t={common} /> : null}
                        {notice ? <CardError error={notice} t={common} /> : null}
                    </div>
                </div>
                {view ? <PageModelNote model={pageModel} /> : null}
            </div>
            <div className="ai-card__tools"><div className="ai-card__actions ai-card__primary-actions">
                {view?.text ? copyButton('translation') : null}
                <span className="ai-card__spacer" />
                {busy ? <button type="button" className="ai-btn ai-card__stop" onClick={onStop}><StopIcon />{common.t('action.stop')}</button> : <>
                    {view?.status === 'completed' ? <button type="button" className="ai-btn ai-btn--icon" disabled={handing} aria-label={common.t('action.translateAgain')} title={common.t('action.translateAgain')} onClick={again}><RefreshIcon /></button> : null}
                    <CardRecovery t={common} retryDisabled={handing} onRetry={retryable ? again : undefined} onOptions={needsSetup ? onOpenOptions : undefined} />
                </>}
            </div></div>
        </> : <>
            {status}
            {actions ? <div className="ai-card__tools"><div className="ai-card__actions ai-card__primary-actions"><span className="ai-card__spacer" />{actions}</div></div> : null}
        </>}
    </section>
}
