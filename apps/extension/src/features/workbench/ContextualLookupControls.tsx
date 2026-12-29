import { useLayoutEffect, type ReactNode, type Ref, type RefObject } from 'react'
import { revealSelectionBar } from '../contextual-lookup/lookup-candidate-boundary'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { BackIcon, SpeakerIcon, StopIcon } from '../../ui/icons'

/** Presentation only; App and the workbench session own selection and attempts. */
export function ContextualLookupControls({ groupRef, submitRef, translateRef, cancelRef, onCancel, candidateRef, automatic, count, candidateTerm, currentTerm, disabled, taking, canBack, speechAvailable, speakingSelected, onLookup, onTranslate, onExit, onBack, onListen }: {
    groupRef: Ref<HTMLDivElement>
    submitRef: Ref<HTMLButtonElement>
    translateRef: Ref<HTMLButtonElement>
    cancelRef: Ref<HTMLButtonElement>
    onCancel: () => void
    candidateRef: RefObject<HTMLDivElement | null>
    automatic?: ReactNode
    count?: ReactNode
    candidateTerm: string | undefined
    currentTerm: string | undefined
    disabled: boolean
    taking: boolean
    canBack: boolean
    speechAvailable: boolean
    speakingSelected: boolean
    onLookup: () => void
    /** Opens the selected text on its own, without the sentence. */
    onTranslate: () => void
    onExit: () => void
    onBack: () => void
    onListen: () => void
}) {
    const t = useMessages(sidepanelMessages)
    useLayoutEffect(() => {
        if (candidateTerm && candidateRef.current) revealSelectionBar(candidateRef.current)
    }, [candidateTerm, candidateRef])
    return <div className="contextual-lookup" ref={groupRef} tabIndex={-1} role="group" aria-label={t.t('lookup.action')}>
        <div className="lookup-candidate-slot" ref={candidateRef} onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); onCancel() }
        }}>
            <div className="selection-bar" hidden={!candidateTerm}>
                {candidateTerm ? <span className="selection-preview lookup-candidate">{Array.from(candidateTerm).slice(0, 80).join('')}</span> : null}
                <button ref={translateRef} type="button" className="lookup-translate" disabled={disabled || !candidateTerm} aria-label={t.t('lookup.translateLabel')} onClick={onTranslate}>{t.t('lookup.translate')}</button>
                <button ref={submitRef} type="button" className="lookup-submit" disabled={disabled || !candidateTerm} title={t.t('lookup.submitHint')} onClick={onLookup}>{t.t('lookup.submit')}</button>
                <button ref={cancelRef} type="button" className="selection-cancel" title={t.t('lookup.cancel')} aria-label={t.t('lookup.cancel')} onClick={onCancel} />
            </div>
        </div>
        <div className="source-meta">
            {automatic}
            {count}
        </div>
        {currentTerm ? <>
            <p className="lookup-current">{t.t('lookup.current', { term: currentTerm })}</p>
            <div className="row lookup-actions">
                <button type="button" disabled={taking || !canBack} onClick={onBack}><BackIcon />{t.t('lookup.back')}</button>
                <button type="button" disabled={taking} title={t.t('lookup.exitHint')} onClick={onExit}>{t.t('lookup.exit')}</button>
                {speechAvailable ? <button type="button" disabled={taking} aria-pressed={speakingSelected} onClick={onListen}>{speakingSelected ? <StopIcon /> : <SpeakerIcon />}{t.t(speakingSelected ? 'lookup.stopReading' : 'lookup.listen')}</button> : null}
            </div>
        </> : null}
    </div>
}
