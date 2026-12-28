import { lazy } from 'react'
import { loadPageMarkdownLexer } from '../markdown/markdown-lexer-api'
import { ResultViewContent, type ResultViewContentProps } from './ResultViewContent'

export { STREAMING_MARKDOWN_LIMIT } from './ResultViewContent'
export type ResultViewProps = Omit<ResultViewContentProps, 'renderer'> & Pick<Partial<ResultViewContentProps>, 'renderer'>

/** The lexer is the script the Quick UI already loads; one packaged copy serves both. */
const LazyMarkdownView = lazy(async () => {
    const [lexer, { createMarkdownView }] = await Promise.all([loadPageMarkdownLexer(), import('../markdown/MarkdownView')])
    return { default: createMarkdownView(lexer) }
})

/** Extension-page wrapper: preserves the original lazy Markdown boundary. */
export function ResultView({ renderer = LazyMarkdownView, ...props }: ResultViewProps) {
    return <ResultViewContent {...props} renderer={renderer} />
}
