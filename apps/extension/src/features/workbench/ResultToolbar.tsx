import type { ReactNode, RefObject } from 'react'
import { commonMessages } from '../../i18n/messages/common'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { SpeakButton } from '../../ui/buttons'
import { CopyIcon, MoreIcon, RefreshIcon, StopIcon } from '../../ui/icons'
import { isMarkdownOutput } from '../translation/output-rendering'
import type { TranslationViewState } from '../translation/use-translation'
import { PanelPopover } from './PanelPopover'

/** Receives actual qualifications and handlers; it never reads or captures a task itself. */
export function ResultToolbar({ result, markdown, copyStatus, taking, busy, speechAvailable, speaking, onCopy, onListen, onStop, onTranslateAgain, canTranslateAgain, collect, options, feedback, open, onOpenChange, overlay, boundary, fallbackFocus }: {
    result: TranslationViewState
    markdown: boolean
    copyStatus: 'copied' | 'unavailable' | undefined
    taking: boolean
    busy: boolean
    speechAvailable: boolean
    speaking: boolean
    onCopy: () => void
    onListen: () => void
    onStop: () => void
    onTranslateAgain: () => void
    canTranslateAgain: boolean
    collect: ReactNode
    options: ReactNode
    feedback: ReactNode
    open: boolean
    onOpenChange: (open: boolean) => void
    overlay: RefObject<HTMLDivElement | null>
    boundary: RefObject<HTMLElement | null>
    fallbackFocus: RefObject<HTMLElement | null>
}) {
    const common = useMessages(commonMessages), t = useMessages(sidepanelMessages)
    const formatName = t.t(isMarkdownOutput(result.outputRenderingFormat, markdown) ? 'result.format.markdown' : 'result.format.text')
    const format = result.outputRenderingFormat === 'inherit' ? t.t('result.format.inherit', { format: formatName }) : formatName
    return <footer className="result-toolbar">
        <div className="result-actions">
            <button type="button" className="quiet small" disabled={!result.text || taking} onClick={onCopy}><CopyIcon />{copyStatus === 'copied' ? common.t('action.copied') : common.t('action.copy')}</button>
            {speechAvailable ? <SpeakButton speaking={speaking} className="quiet small" disabled={!result.text || busy || taking} onClick={onListen}>{speaking ? common.t('action.stopReading') : common.t('action.listen')}</SpeakButton> : null}
            {collect}
        </div>
        {result.status === 'completed' && !busy ? <button type="button" className="quiet small" disabled={!canTranslateAgain} onClick={onTranslateAgain}><RefreshIcon />{common.t('action.translateAgain')}</button> : null}
        <PanelPopover open={open} onOpenChange={onOpenChange} disabled={!result.text && !options} title={t.t('result.options')} closeLabel={t.t('result.close')}
            triggerLabel={t.t('result.options')} triggerClassName="quiet icon-button result-options-trigger" triggerContent={<MoreIcon />}
            placement="top-end" overlay={overlay} boundary={boundary} fallbackFocus={fallbackFocus}>
            <div className="result-options">
                {result.text ? <p className="result-format hint">{t.t('result.format', { format })}</p> : null}
                {options}
            </div>
        </PanelPopover>
        {busy ? <button type="button" className="quiet small danger result-stop" onClick={onStop}><StopIcon />{common.t('action.stop')}</button> : null}
        {feedback}
    </footer>
}
