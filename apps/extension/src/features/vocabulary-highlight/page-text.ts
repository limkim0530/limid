/** Longest text of one lookup; equals `MAX_VOCABULARY_MATCH_TEXT_LENGTH` in contracts (locked by a test). */
export const MAX_RUN_LENGTH = 10_000

/**
 * Code, controls, editable text and excluded content are never marked. `aria-hidden` alone is no reason: it only
 * concerns screen readers, and the text is usually visible. Together with `role="presentation"` it is the drawn layer
 * of a code editor (Monaco, GitHub). Icon fonts draw one icon for a word like "search".
 */
const IGNORED = 'script,style,noscript,template,textarea,input,select,option,button,pre,code,kbd,samp,svg,math,'
    + '[contenteditable]:not([contenteditable="false" i]),[role="code"],[role="presentation"][aria-hidden="true"],'
    + '[class*="material-icons"],[class*="material-symbols"],[class*="google-symbols"],[data-limid-ignore]'
/** Reading aids sit between the characters of a word without being part of it. */
const RUBY_NOTES = 'rt,rp'

interface TextPiece {
    node: Text
    data: string
    /** Position of the node's first character in the joined text. */
    start: number
}

/** Text a reader sees without a break: inline elements are joined, blocks and line breaks separate it. */
export interface TextRun {
    text: string
    /** The language the page declares below `<body>`; empty when the language of the page applies. */
    language: string
    /** Position of `text` in the joined pieces; not zero only for the later parts of a very long run. */
    offset: number
    pieces: readonly TextPiece[]
}

export interface TextMark {
    range: StaticRange
    nodes: readonly Node[]
}

const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE
const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE
const elementOf = (node: Node): Element | null => isElement(node) ? node : node.parentElement
const flowsInline = (element: Element): boolean => /^(?:inline|contents|ruby)$/.test(getComputedStyle(element).display)

export function isIgnored(node: Node): boolean {
    return Boolean(elementOf(node)?.closest(`${IGNORED},${RUBY_NOTES}`))
}

/** The nearest element that is not laid out inside a line: the unit that is observed, collected and marked. */
export function textBlock(node: Node): Element | undefined {
    let element = elementOf(node)
    while (element && element !== document.body && flowsInline(element)) element = element.parentElement
    return element ?? undefined
}

/** Visits every text that may be marked below an element that is not ignored itself. */
export function createTextWalker(root: Element): TreeWalker {
    const ignored = `${IGNORED},${RUBY_NOTES}`
    return document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
        if (isElement(node)) return node.matches(ignored) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
        return /\S/.test((node as Text).data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    })
}

/** `<html>` and `<body>` do not count: templates often declare a wrong language there. */
function declaredLanguage(element: Element): string {
    const holder = element.closest('[lang]')
    return holder && holder !== document.body && holder !== document.documentElement ? holder.getAttribute('lang') ?? '' : ''
}

/** The runs of one block. Blocks inside it have their own turn; ignored content separates the text around it. */
export function collectRuns(block: Element): TextRun[] {
    const runs: TextRun[] = []
    let pieces: TextPiece[] = []
    let text = ''
    const finish = (language: string): void => {
        for (let offset = 0; offset < text.length;) {
            let end = Math.min(text.length, offset + MAX_RUN_LENGTH)
            if (end < text.length) {
                const space = text.slice(offset, end).search(/\s\S*$/)
                if (space > 0) end = offset + space
            }
            const part = text.slice(offset, end)
            if (/\S/.test(part)) runs.push({ text: part, language, offset, pieces })
            offset = end
        }
        pieces = []
        text = ''
    }
    const visit = (parent: Element, language: string): void => {
        for (let child = parent.firstChild; child; child = child.nextSibling) {
            if (isText(child)) {
                const { data } = child
                if (data) pieces.push({ node: child, data, start: text.length })
                text += data
            } else if (isElement(child) && !child.matches(RUBY_NOTES)) {
                const own = child.getAttribute('lang') ?? language
                const inline = child.localName !== 'br' && !child.matches(IGNORED) && flowsInline(child)
                if (inline && own === language) visit(child, language)
                else {
                    finish(language)
                    if (inline) {
                        visit(child, own)
                        finish(own)
                    }
                }
            }
        }
    }
    const language = declaredLanguage(block)
    visit(block, language)
    finish(language)
    return runs
}

/** Ranges for ascending start and end pairs of a run. Text that changed since it was collected gets no mark. */
export function marksInRun(run: TextRun, positions: readonly number[]): TextMark[] {
    const marks: TextMark[] = []
    const { pieces } = run
    const endOf = (index: number): number => {
        const piece = pieces[index]
        return piece ? piece.start + piece.data.length : Infinity
    }
    let index = 0
    for (let pair = 0; pair + 1 < positions.length; pair += 2) {
        const start = run.offset + (positions[pair] ?? 0), end = run.offset + (positions[pair + 1] ?? 0)
        while (endOf(index) <= start) index += 1
        let last = index
        while (endOf(last) < end) last += 1
        const spanned = pieces.slice(index, last + 1)
        const [first] = spanned, final = spanned.at(-1)
        if (!first || !final || spanned.some(({ node, data }) => node.data !== data)) continue
        marks.push({
            range: new StaticRange({ startContainer: first.node, startOffset: start - first.start, endContainer: final.node, endOffset: end - final.start }),
            nodes: spanned.map(({ node }) => node),
        })
    }
    return marks
}
