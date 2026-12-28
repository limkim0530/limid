import { Fragment, Suspense, useMemo, useRef, type ComponentType, type ReactNode } from 'react'
import type { MarkdownViewProps } from '../markdown/markdown-view-props'
import { useThrottledText } from '../markdown/use-throttled-text'
import type { TranslationViewState } from './use-translation'
import { InlineSpeechButton } from './InlineSpeechButton'
import type { InlineSpeechControls } from './inline-speech-controls'
import { DictionaryResult } from './DictionaryResult'
import { dictionaryView } from './dictionary-view'

/** Above this size the streaming render falls back to plain text until the terminal state. */
export const STREAMING_MARKDOWN_LIMIT = 60_000

export interface ResultViewContentProps {
    text: string
    status: TranslationViewState['status']
    markdown: boolean
    /** Every caller owns its loading boundary; no default renderer enters this module. */
    renderer: ComponentType<MarkdownViewProps>
    wordHover?: boolean
    controls?: InlineSpeechControls | undefined
    current?: (() => boolean) | undefined
    dictionary?: boolean | undefined
    /** Resolved result target, or this request's target before resolution. */
    targetLanguage?: string | undefined
    truncated?: boolean | undefined
}


export function PlainResultText({ text, controls, wordHover = false }: { text: string; controls?: InlineSpeechControls | undefined; wordHover?: boolean }) {
    const leaf = (value: string): ReactNode => wordHover ? <span data-ai-word-text="">{value}</span> : value
    const parts: ReactNode[] = []
    let cursor = 0
    if (controls) {
        for (const anchor of controls.document.anchors) {
            if (anchor.insertOffset < cursor || anchor.insertOffset > text.length || text.slice(anchor.start, anchor.end) !== anchor.text) return <div className="plain" data-ai-result-text="">{leaf(text)}</div>
            parts.push(<Fragment key={anchor.id}>{leaf(text.slice(cursor, anchor.insertOffset))}<InlineSpeechButton anchor={anchor} controls={controls} /></Fragment>)
            cursor = anchor.insertOffset
        }
    }
    return <div className="plain" data-ai-result-text="">{parts}{leaf(text.slice(cursor))}</div>
}

export function ResultViewContent({ text, status, markdown, renderer, controls, wordHover = false, current, dictionary = false, targetLanguage, truncated = false }: ResultViewContentProps) {
    const words = wordHover && status === 'completed' && text.length <= STREAMING_MARKDOWN_LIMIT
    const busy = status === 'connecting' || status === 'streaming'
    const view = useMemo(() => dictionary && !truncated && (busy || status === 'completed') ? dictionaryView(text, status === 'completed') : undefined, [dictionary, truncated, busy, status, text])
    const throttled = useThrottledText(text, { active: busy && markdown })
    const useMarkdown = markdown && (!busy || throttled.length <= STREAMING_MARKDOWN_LIMIT)
    const inline = status === 'completed' ? controls : undefined
    const Renderer = renderer
    const presentation = useRef({ controls: inline, markdown: useMarkdown, Renderer })
    presentation.current = { controls: inline, markdown: useMarkdown, Renderer }
    const renderedControls = inline ? { ...inline, onUnavailable: () => {
        if (presentation.current.controls === inline && presentation.current.markdown && presentation.current.Renderer === Renderer) inline.onUnavailable?.()
    } } : undefined
    if (view) return <DictionaryResult view={view} controls={inline} wordHover={words} targetLanguage={targetLanguage} />
    const content = !useMarkdown ? <PlainResultText text={text} controls={inline} wordHover={words} /> : (
        <Suspense fallback={<PlainResultText text={throttled} />}>
            <Renderer text={throttled} enhance={status === 'completed'} controls={renderedControls} wordHover={words} current={current} />
        </Suspense>
    )
    return dictionary ? <div className="dictionary-fallback">{content}</div> : content
}
