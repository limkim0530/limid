import type { ReactNode, RefObject } from 'react'
import { isValidContextualLookup } from '@limid/contracts'
import { commonMessages } from '../../i18n/messages/common'
import { sidepanelMessages } from '../../i18n/messages/sidepanel'
import { useMessages } from '../../i18n/react'
import { ResultView } from '../translation/ResultView'
import { HistorySaveWarning } from '../translation/HistorySaveWarning'
import { isMarkdownOutput } from '../translation/output-rendering'
import type { TranslationViewState } from '../translation/use-translation'
import type { InlineSpeechControls } from '../translation/inline-speech-controls'

export function WorkbenchResult({ result, markdown, heading, meta, children, controls, wordHover = false, resultRoot }: {
    result: TranslationViewState
    markdown: boolean
    heading: ReactNode
    meta?: ReactNode
    children: ReactNode
    wordHover?: boolean
    resultRoot?: RefObject<HTMLDivElement | null>
    controls?: InlineSpeechControls | undefined
}) {
    const t = useMessages(sidepanelMessages)
    const common = useMessages(commonMessages)
    const busy = result.status === 'connecting' || result.status === 'streaming'
    const markdownOutput = isMarkdownOutput(result.outputRenderingFormat, markdown)
    const range = result.input?.contextualLookup
    const original = result.input?.text ?? ''
    const contextual = range !== undefined && isValidContextualLookup(original, range)
    return <section className="result-panel" aria-label={t.t('result.label')} aria-busy={busy} tabIndex={0}>
        <div className="section-heading result-heading">
            <div className="result-title-group">{heading}</div>
            {meta}
        </div>
        {contextual ? <p className="lookup-result-source">{t.t('lookup.current', { term: original.slice(range.start, range.end) })}</p> : null}
        {result.text ? <div className="translation-result" aria-live="polite" ref={resultRoot} tabIndex={0}><ResultView text={result.text} status={result.status} markdown={markdownOutput} controls={controls} wordHover={wordHover && !result.truncated} dictionary={result.resolution?.dictionary ?? /^\s*Word(?:: |： ?)/.test(result.text)} targetLanguage={result.language?.targetLanguage ?? result.input?.targetLanguage} truncated={result.truncated} /></div>
            : busy || result.status === 'idle' ? <p className="result-placeholder">{busy ? common.t('status.waitingForProvider') : t.t('result.placeholder')}</p> : null}
        <HistorySaveWarning warning={result.historyWarning} />
        {children}
    </section>
}
