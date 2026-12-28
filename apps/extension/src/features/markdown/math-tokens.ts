import type { TokenizerExtension } from 'marked'

export interface MathToken {
    type: 'math-inline' | 'math-block'
    raw: string
    text: string
    display: boolean
}

/** Keep currency, escapes, code and incomplete delimiters out of the math renderer. */
export const mathExtensions: TokenizerExtension[] = [
    {
        name: 'math-block',
        level: 'block',
        start: (source) => source.search(/^ {0,3}(?:\$\$|\\\[)/m),
        tokenizer(source) {
            const match = /^ {0,3}(\$\$|\\\[)/.exec(source)
            if (!match) return undefined
            const open = match[0]
            const close = match[1] === '$$' ? '$$' : '\\]'
            const end = closingIndex(source, close, open.length)
            if (end < 0 || !/^[\t ]*(?:\n|$)/.test(source.slice(end + close.length))) return undefined
            const text = source.slice(open.length, end).trim()
            if (!text) return undefined
            const tail = /^[\t ]*(?:\n|$)/.exec(source.slice(end + close.length))?.[0] ?? ''
            return { type: 'math-block', raw: source.slice(0, end + close.length + tail.length), text, display: true }
        },
    },
    {
        name: 'math-inline',
        level: 'inline',
        start: (source) => source.search(/\$|\\\(/),
        tokenizer(source) {
            const parens = source.startsWith('\\(')
            if (!parens && (!source.startsWith('$') || source.startsWith('$$') || /^\s/.test(source.slice(1)))) return undefined
            const open = parens ? '\\(' : '$'
            const close = parens ? '\\)' : '$'
            const end = closingIndex(source, close, open.length)
            if (end < 0) return undefined
            const text = source.slice(open.length, end)
            if (!text.trim() || text.includes('\n')) return undefined
            // Amounts followed by prose must not pair with dollars inside later code.
            if (!parens && (/^\d[\d,.]*(?:$|[\t ]+[a-zA-Z]|\.[\t ])/.test(text) || text.includes('`'))) return undefined
            if (!parens && (/\s$/.test(text) || /[\d$]/.test(source[end + 1] ?? '') || source[end - 1] === '$')) return undefined
            return { type: 'math-inline', raw: source.slice(0, end + close.length), text, display: false }
        },
    },
]

function closingIndex(source: string, delimiter: string, from: number): number {
    let index = source.indexOf(delimiter, from)
    while (index >= 0) {
        let slashes = 0
        for (let before = index - 1; before >= 0 && source[before] === '\\'; before -= 1) slashes += 1
        if (slashes % 2 === 0) return index
        index = source.indexOf(delimiter, index + delimiter.length)
    }
    return -1
}
