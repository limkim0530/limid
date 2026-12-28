import type { VocabularyItemV1 } from '@limid/contracts'
import { useLayoutEffect, useRef, type MouseEvent } from 'react'
import { failureText } from '../../i18n/describe-error'
import { languageName } from '../../i18n/language-names'
import { commonMessages } from '../../i18n/messages/common'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { RefreshIcon } from '../../ui/icons'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { ResultView } from '../translation/ResultView'
import { RecordIcon } from '../workbench/RecordIcon'
import { useVocabularyReview } from './use-vocabulary-review'

export interface VocabularyReviewProps {
    client: Pick<VocabularyClient, 'sample' | 'review'>
    markdown?: boolean
    onExit: () => void
    onListen?: ((item: VocabularyItemV1) => void) | undefined
    onStopListening?: ((id?: string) => void) | undefined
    speakingId?: string | undefined
}

export function VocabularyReview({ client, markdown = true, onExit, onListen, onStopListening, speakingId }: VocabularyReviewProps) {
    const common = useMessages(commonMessages)
    const panel = useMessages(sidepanelMessages)
    const review = useVocabularyReview(client)
    const { state } = review
    const word = state.phase === 'round' ? state.items[state.index] : undefined
    const title = useRef<HTMLHeadingElement>(null)
    const heading = useRef<HTMLHeadingElement>(null)
    const summary = useRef<HTMLDivElement>(null)
    const answer = useRef<HTMLDivElement>(null)
    const revealOrigin = useRef<HTMLElement | null>(null)

    useLayoutEffect(() => {
        if (state.phase === 'complete') summary.current?.focus()
        else (heading.current ?? title.current)?.focus()
    }, [word?.id, state.phase])
    useLayoutEffect(() => {
        const origin = revealOrigin.current
        if (!origin || state.phase !== 'round' || !state.revealed) return
        revealOrigin.current = null
        if (document.activeElement === origin || document.activeElement === document.body) answer.current?.focus()
    })

    const advance = (): void => { if (review.next() && word) onStopListening?.(word.id) }
    const exit = (): void => {
        if (!review.end()) return
        if (word) onStopListening?.(word.id)
        onExit()
    }
    const reveal = (event: MouseEvent<HTMLButtonElement>): void => {
        if (!review.current()) return
        revealOrigin.current = event.currentTarget
        void review.reveal()
    }

    return (
        <section className="vocabulary-review record-panel" aria-label={panel.t('review.label')} onKeyDown={event => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            event.preventDefault()
            event.stopPropagation()
            exit()
        }}>
            <div className="review-header section-heading">
                <h2 ref={title} tabIndex={-1}>{panel.t('review.label')}</h2>
                <button type="button" className="quiet review-back" onClick={exit}><RecordIcon name="back" />{panel.t('review.back')}</button>
            </div>
            {state.phase === 'loading' ? <p className="hint record-status" role="status">{panel.t('review.loading')}</p> : null}
            {state.phase === 'failed' ? <div className="alert" role="alert">{failureText(state.error, common, panel.t('review.loadFailed'))} <button type="button" onClick={review.start}>{common.t('action.retry')}</button></div> : null}
            {state.phase === 'complete' ? (
                <div className="review-summary stack" role="status" tabIndex={-1} ref={summary}>
                    <h3>{panel.t(state.total ? 'review.complete' : 'review.empty')}</h3>
                    {state.total ? <p>{panel.t('review.summary', { reviewed: state.reviewed, skipped: state.total - state.reviewed })}</p> : null}
                    <button type="button" className="primary align-start" onClick={review.start}><RefreshIcon />{panel.t(state.total ? 'review.again' : 'review.reload')}</button>
                </div>
            ) : null}
            {state.phase === 'round' && word ? (
                <>
                    <div className="review-progress">
                        <p className="hint" role="status">{panel.t('review.progress', { current: state.index + 1, total: state.items.length })}</p>
                        <progress aria-hidden="true" value={state.index + 1} max={state.items.length} />
                    </div>
                    <article className="review-card" aria-labelledby="review-term">
                        <span className="badge">{panel.t('vocabulary.languages', { source: word.sourceLanguage === 'auto' ? panel.t('vocabulary.auto') : languageName(word.sourceLanguage, common.locale), target: languageName(word.targetLanguage, common.locale) })}</span>
                        <div className="review-word">
                            <h3 id="review-term" className="review-term" ref={heading} tabIndex={-1}>{word.term}</h3>
                            {onListen ? <button type="button" className="record-icon-button" aria-label={speakingId === word.id ? common.t('action.stop') : common.t('action.listen')} aria-pressed={speakingId === word.id} onClick={() => { if (review.current()) onListen(word) }}><RecordIcon name={speakingId === word.id ? 'stop' : 'listen'} /></button> : null}
                        </div>
                        <div id="review-answer" ref={answer} className="review-answer" tabIndex={-1} hidden={!state.revealed}>
                            {state.revealed ? <div className="record-content">
                                <h4>{panel.t('review.answer')}</h4>
                                {state.save === 'missing' ? <p role="status">{panel.t('review.removed')}</p> : word.description
                                    ? <ResultView text={word.description} status="completed" markdown={markdown} />
                                    : <p className="hint">{panel.t('review.noDescription')}</p>}
                            </div> : null}
                        </div>
                        {!state.revealed ? <p className="hint review-prompt">{panel.t('review.prompt')}</p> : null}
                        <div className="row review-actions">
                            {!state.revealed ? <button type="button" className="primary" aria-expanded={false} aria-controls="review-answer" onClick={reveal}>{panel.t('review.reveal')}</button> : null}
                            {state.save === 'saving' ? <span role="status">{panel.t('review.saving')}</span> : null}
                            {state.save === 'saved' || state.save === 'missing' ? <button type="button" className="primary" onClick={advance}>{panel.t(state.index + 1 === state.items.length ? 'review.finish' : 'review.next')}</button> : <button type="button" className="quiet" disabled={state.save === 'saving'} onClick={advance}>{panel.t('review.skip')}</button>}
                        </div>
                        {state.save === 'saved' ? <p className="hint" role="status">{panel.t('vocabulary.reviewed', { count: word.reviewCount })}</p> : null}
                        {state.save === 'failed' ? <div className="alert" role="alert">{failureText(state.error, common, panel.t('review.saveFailed'))} <button type="button" onClick={reveal}>{common.t('action.retry')}</button></div> : null}
                    </article>
                </>
            ) : null}
        </section>
    )
}
