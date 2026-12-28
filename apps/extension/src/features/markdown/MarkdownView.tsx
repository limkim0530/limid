import { useMemo, type ComponentType } from 'react'
import type { MarkdownLexer } from './markdown-lexer-api'
import MarkdownTokensView from './MarkdownTokensView'
import type { MarkdownViewProps } from './markdown-view-props'

export type { MarkdownViewProps } from './markdown-view-props'
export { renderMarkdownTokens } from './MarkdownTokensView'

/** Extension-page view over a loaded lexer: text and tokens change in the same render. */
export function createMarkdownView(lexer: MarkdownLexer): ComponentType<MarkdownViewProps> {
    return function MarkdownView(props) {
        const tokens = useMemo(() => lexer.lex(props.text), [props.text])
        return <MarkdownTokensView {...props} tokens={tokens} />
    }
}
