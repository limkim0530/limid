import { useLayoutEffect, useRef, useState } from 'react'
import { quickMessages } from '../../i18n/messages/quick'
import { useMessages } from '../../i18n/react'
import { PlainResultText } from '../translation/ResultViewContent'
import type { MarkdownToken } from './lex-markdown'
import type { MarkdownViewProps } from './markdown-view-props'
import { loadMarkdownLexer } from './markdown-lexer-api'
import MarkdownTokensView from './MarkdownTokensView'

/** Loading is display-only. Hidden pages may finish the same current display; old tasks cannot adopt. */
export default function QuickMarkdownView(props: MarkdownViewProps) {
    const quick = useMessages(quickMessages)
    const [retry, setRetry] = useState(0)
    const [view, setView] = useState<{ text: string; tokens?: MarkdownToken[]; failed?: boolean }>()
    const current = useRef(props)
    current.current = props
    useLayoutEffect(() => {
        let live = true
        const adopt = (): boolean => live && current.current.text === props.text && (current.current.current?.() ?? true)
        void loadMarkdownLexer().then(lexer => {
            if (!adopt()) return
            const tokens = lexer.lex(props.text)
            if (adopt()) setView({ text: props.text, tokens })
        }).catch(() => { if (adopt()) setView({ text: props.text, failed: true }) })
        return () => { live = false }
    }, [props.text, retry])
    if (view?.text === props.text && view.tokens) return <MarkdownTokensView {...props} tokens={view.tokens} />
    return <>
        <PlainResultText text={props.text} controls={props.controls} wordHover={props.wordHover ?? false} />
        {view?.text === props.text && view.failed ? <p className="ai-card__muted" role="status">{quick.t('card.markdownUnavailable')} <button type="button" className="ai-btn small" onClick={() => { setView(undefined); setRetry(value => value + 1) }}>{quick.t('card.retryDisplay')}</button></p> : null}
    </>
}
