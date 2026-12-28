import { Marked, type Token, type Tokens } from 'marked'
import { mathExtensions } from './math-tokens'

/**
 * The only place `marked` is imported. We use the lexer alone: it produces a
 * token tree and never an HTML string. `marked.parse` must not be called
 * anywhere in this repository.
 */
const instance = new Marked({ gfm: true, breaks: true })
instance.use({ extensions: mathExtensions })

export type MarkdownToken = Token

export function lexMarkdown(text: string): MarkdownToken[] {
    if (text.length > 400_000) return plainTokens(text)
    try {
        return protectMathInHtml(instance.lexer(text))
    } catch {
        // Fallback keeps the result readable; the raw text goes through React's escaping.
        return plainTokens(text)
    }
}

function plainTokens(text: string): MarkdownToken[] {
    const paragraph: Tokens.Paragraph = { type: 'paragraph', raw: text, text, tokens: [{ type: 'text', raw: text, text }] }
    return [paragraph]
}

/** Marked lexes inline HTML tags and their text as sibling tokens. Keep math out of an open tag pair. */
function protectMathInHtml(tokens: MarkdownToken[], html = { depth: 0 }): MarkdownToken[] {
    return tokens.map((token) => {
        if (token.type === 'html') {
            html.depth = Math.max(0, html.depth + htmlDelta(token.raw))
            return token
        }
        if ((token.type === 'math-inline' || token.type === 'math-block') && html.depth > 0) {
            return { type: 'text', raw: token.raw, text: token.raw }
        }
        if (token.type === 'list') {
            const list = token as Tokens.List
            return { ...list, items: list.items.map((item) => ({ ...item, tokens: protectMathInHtml(item.tokens, { ...html }) })) }
        }
        if (token.type === 'table') {
            const table = token as Tokens.Table
            const cell = (value: Tokens.TableCell): Tokens.TableCell => ({ ...value, tokens: protectMathInHtml(value.tokens, { ...html }) })
            return { ...table, header: table.header.map(cell), rows: table.rows.map((row) => row.map(cell)) }
        }
        return 'tokens' in token && Array.isArray(token.tokens) ? { ...token, tokens: protectMathInHtml(token.tokens, html) } : token
    })
}

function htmlDelta(raw: string): number {
    let delta = 0
    for (const match of raw.matchAll(/<\/?([a-z][\w:-]*)(?:\s[^>]*)?>/gi)) {
        const tag = match[1]?.toLowerCase()
        if (!tag || /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag) || match[0].endsWith('/>')) continue
        delta += match[0].startsWith('</') ? -1 : 1
    }
    return delta
}
