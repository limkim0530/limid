import { describe, expect, it } from 'vitest'
import type { Tokens } from 'marked'
import { lexMarkdown, type MarkdownToken } from './lex-markdown'
import type { MathToken } from './math-tokens'

function mathTokens(tokens: readonly MarkdownToken[]): MathToken[] {
    return tokens.flatMap((token) => {
        if (token.type === 'math-inline' || token.type === 'math-block') return [token as MathToken]
        if ('tokens' in token && Array.isArray(token.tokens)) return mathTokens(token.tokens)
        if (token.type === 'list') return (token as Tokens.List).items.flatMap((item) => mathTokens(item.tokens))
        if (token.type === 'table') return [(token as Tokens.Table).header, ...(token as Tokens.Table).rows].flatMap((row) => row.flatMap((cell) => mathTokens(cell.tokens)))
        return []
    })
}

describe('math delimiters', () => {
    it('recognizes dollar and parenthesis inline math without consuming surrounding Markdown', () => {
        const tokens = lexMarkdown(String.raw`Before **$x^2$** and \(\frac{a}{b}\), plus $2 + 2$, after.`)
        expect(mathTokens(tokens).map(({ text, display }) => ({ text, display }))).toEqual([
            { text: 'x^2', display: false }, { text: String.raw`\frac{a}{b}`, display: false },
            { text: '2 + 2', display: false },
        ])
    })

    it('recognizes single-line and multiline display blocks adjacent to paragraphs', () => {
        const tokens = lexMarkdown('Before\n$$x^2$$\nAfter\n\\[\n\\frac{1}{2}\n\\]\n')
        expect(mathTokens(tokens).map(({ text, display }) => ({ text, display }))).toEqual([
            { text: 'x^2', display: true }, { text: '\\frac{1}{2}', display: true },
        ])
        expect(tokens.filter((token) => token.type === 'paragraph')).toHaveLength(2)
    })

    it('supports math in lists, blockquotes and table cells', () => {
        const source = '- $a$\n- $b$\n\n> \\(c\\)\n\n| formula |\n| --- |\n| $d$ |'
        expect(mathTokens(lexMarkdown(source)).map((token) => token.text)).toEqual(['a', 'b', 'c', 'd'])
    })

    it('leaves currency, whitespace-delimited dollars, escaped dollars and empty math as text', () => {
        for (const text of [String.raw`Cost \$10 and \$20.`, '$10 and $20', '$ 5 $', '$$', '\\( \\)', 'Pay $5.00 today, $10.00 tomorrow.', 'Prices $10 and $20. Inline code `$x$`.']) {
            expect(mathTokens(lexMarkdown(text)), text).toEqual([])
        }
    })

    it('leaves incomplete and multiline inline formulas as text', () => {
        for (const text of ['$x + y', String.raw`\(x + y`, '$x\ny$', '$$\nx + y', '\\[\nx + y', '$$x$$ trailing']) {
            expect(mathTokens(lexMarkdown(text)), text).toEqual([])
        }
    })

    it('does not parse math inside code or raw HTML blocks', () => {
        const source = '`$x$` and `\\(y\\)`\n\n```latex\n$$z$$\n```\n\n<div>\n$x$\n</div>\n\n<span>**$inline$**</span>\n\n- <span>$list$</span>\n\n| raw |\n| --- |\n| <span>$cell$</span> |'
        expect(mathTokens(lexMarkdown(source))).toEqual([])
    })

    it('keeps escaped closing delimiters inside formulas', () => {
        expect(mathTokens(lexMarkdown(String.raw`$x+\$+y$`))[0]?.text).toBe(String.raw`x+\$+y`)
    })
})
