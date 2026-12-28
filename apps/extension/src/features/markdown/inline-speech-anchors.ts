import type { InlineSpeechAnchor, InlineSpeechDocument } from '@limid/core/speech'
import type { Tokens } from 'marked'
import type { MarkdownToken } from './lex-markdown'

function paragraph(token: MarkdownToken | undefined, text?: string): token is Tokens.Paragraph {
    if (token?.type !== 'paragraph') return false
    const p = token as Tokens.Paragraph
    return (text === undefined || p.text === text)
        && p.tokens.length > 0 && p.tokens.every(child => child.type === 'br' && child.raw === '\n' || child.type === 'text' && !('tokens' in child && child.tokens))
        && p.tokens.map(child => child.type === 'br' ? child.raw : (child as Tokens.Text).text).join('') === p.text
}

function lineStart(raw: string, offset: number): number {
    return Math.max(raw.lastIndexOf('\n', offset - 1), raw.lastIndexOf('\r', offset - 1)) + 1
}

/** Map the complete group by top-level token and list-item identity, never by matching arbitrary text leaves. */
export function inlineSpeechAnchors(tokens: readonly MarkdownToken[], raw: string, document: InlineSpeechDocument): ReadonlyMap<MarkdownToken, InlineSpeechAnchor> | undefined {
    const top = tokens.filter(token => token.type !== 'space')
    if (top.some(token => token.type !== 'list' && !paragraph(token))) return undefined
    const first = raw.split(/\r\n|\r|\n/).find(line => line.trim())
    if (!first || !paragraph(top[0], first)) return undefined
    const headerIndex = top.findIndex(token => paragraph(token, 'Examples:'))
    if (headerIndex < 0 || top.filter(token => paragraph(token, 'Examples:')).length !== 1 || top.filter(token => token.type === 'list').length !== 1) return undefined
    const list = top[headerIndex + 1] as Tokens.List | undefined
    const examples = document.anchors.filter(anchor => anchor.kind === 'example')
    if (list?.type !== 'list' || !list.ordered || list.start !== 1 || list.items.length !== examples.length) return undefined
    const mapped = new Map<MarkdownToken, InlineSpeechAnchor>()
    for (const anchor of document.anchors) if (raw.slice(anchor.start, anchor.end) !== anchor.text) return undefined
    const word = document.anchors.find(anchor => anchor.kind === 'word')
    if (word) {
        const phonetics = top[1]
        if (!paragraph(top[0], `Word: ${word.text}`) || !paragraph(phonetics, raw.slice(lineStart(raw, word.insertOffset), word.insertOffset))) return undefined
        mapped.set(phonetics, word)
    }
    for (const [index, item] of list.items.entries()) {
        const anchor = examples[index]
        if (!anchor) return undefined
        const parts = item.tokens.filter(token => token.type !== 'space')
        if (item.task || anchor.ordinal !== index + 1 || !paragraph(parts[0], anchor.text)) return undefined
        const translation = /^(?:\r\n|\r|\n)(?: *(?:\r\n|\r|\n))+ {4}(Translation: [^\r\n]+)/.exec(raw.slice(anchor.end))?.[1]
        if (parts.length !== (translation ? 2 : 1)) return undefined
        if (translation && (!paragraph(parts[1]) || parts[1].text.replace(/^ (?=Translation: )/, '') !== translation)) return undefined
        mapped.set(parts[0], anchor)
    }
    return mapped.size === document.anchors.length ? mapped : undefined
}
