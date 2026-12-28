import type { MarkdownToken } from './lex-markdown'
import { loader, timedUiLoader } from './renderers/load-renderer'

export interface MarkdownLexer { lex(text: string): MarkdownToken[] }
export const MARKDOWN_LEXER_KEY = '__limidMarkdownLexer__'
const MARKDOWN_LEXER_FILE = '/markdown-lexer.js'

function validate(value: unknown): MarkdownLexer | undefined {
    return value && typeof value === 'object' && 'lex' in value && typeof value.lex === 'function' ? value as MarkdownLexer : undefined
}

/** Quick UI: a deadline and a retry, because the card keeps its raw text and offers "Retry display". */
export const loadMarkdownLexer = timedUiLoader<MarkdownLexer>(MARKDOWN_LEXER_KEY, MARKDOWN_LEXER_FILE, validate)
/** Extension pages: the same packaged script behind `React.lazy`, which would keep a missed deadline forever. */
export const loadPageMarkdownLexer = loader<MarkdownLexer>(MARKDOWN_LEXER_KEY, MARKDOWN_LEXER_FILE, validate)
