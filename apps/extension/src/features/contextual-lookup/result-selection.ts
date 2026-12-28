/** Mirrors the ordinary input and visible-result limits; no schemas enter injected UI. */
export const RESULT_SELECTION_LIMIT = 20_000
export const RESULT_SELECTION_NODE_LIMIT = 20_000
export const RESULT_SELECTION_TEXT_LIMIT = 400_000

export interface ResultSelection {
    text: string
    key: string
    range: Range
}
export type ResultSelectionFailure = 'limit' | 'scan' | 'unicode' | 'math'
export type ResultSelectionRead = ResultSelection | { failure: ResultSelectionFailure } | undefined

export function nativeResultSelection(root: HTMLElement): Selection | null {
    const tree = root.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null }
    return tree.getSelection?.() ?? root.ownerDocument.getSelection()
}

export function sameResultRange(a: Range, b: Range): boolean {
    return a.startContainer === b.startContainer && a.startOffset === b.startOffset
        && a.endContainer === b.endContainer && a.endOffset === b.endOffset
}

const excluded = 'button,input,textarea,select,svg,math,script,style,template,[hidden],[aria-hidden="true"]'
const blocks = 'p,li,pre,blockquote,div,section,h1,h2,h3,h4,h5,h6,tr'

/** Only marked, currently rendered body text contributes. Neither HTML nor raw provider output is read. */
export function readResultSelection(root: HTMLElement, selection = nativeResultSelection(root)): ResultSelectionRead {
    if (!root.isConnected || selection?.rangeCount !== 1 || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return
    const doc = root.ownerDocument
    let visits = 0, units = 0, failure: ResultSelectionFailure | undefined
    let start = 0, end = 0
    const parts: string[] = []
    let previous: { block: Element | null; row: Element | null; cell: Element | null } | undefined
    const visible = (element: Element): boolean => {
        const style = doc.defaultView?.getComputedStyle(element)
        return style?.display !== 'none' && style?.visibility !== 'hidden' && style?.visibility !== 'collapse'
    }
    if (root.matches(excluded) || !visible(root)) return
    const nextNode = (value: Node, descend: boolean): Node | null => {
        if (descend && value.firstChild) return value.firstChild
        let node = value
        while (node !== root) {
            if (node.nextSibling) return node.nextSibling
            if (!node.parentNode) return null
            node = node.parentNode
        }
        return null
    }
    const append = (value: string): void => {
        units += value.length
        if (units > RESULT_SELECTION_TEXT_LIMIT) failure = 'scan'
        else parts.push(value)
    }
    for (let node: Node | null = root.firstChild; node && !failure;) {
        if (visits === RESULT_SELECTION_NODE_LIMIT) return { failure: 'scan' }
        visits += 1
        if (node === range.startContainer) start = visits
        if (node === range.endContainer) end = visits
        const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
        if (node.nodeType === Node.ELEMENT_NODE && element) {
            if (element.matches(excluded) || !visible(element)) { node = nextNode(node, false); continue }
            if (element.matches('[data-enhanced="math"]')) {
                if (range.intersectsNode(element)) failure = 'math'
                node = nextNode(node, false); continue
            }
        }
        const valueNode = node
        node = nextNode(node, true)
        if (!range.intersectsNode(valueNode)) continue
        const marker = element?.closest('[data-ai-result-text]')
        if (!element || !marker || !root.contains(marker)) continue
        if (valueNode.nodeType === Node.ELEMENT_NODE) {
            if (element.tagName === 'BR') append('\n')
            continue
        }
        if (valueNode.nodeType !== Node.TEXT_NODE) continue
        const text = valueNode.nodeValue ?? ''
        const from = range.startContainer === valueNode ? range.startOffset : 0
        const to = range.endContainer === valueNode ? range.endOffset : text.length
        if (from >= to) continue
        const value = text.slice(from, to)
        const current = { block: element.closest(blocks), row: element.closest('tr'), cell: element.closest('td,th') }
        if (previous) {
            if (current.row && current.row === previous.row && current.cell !== previous.cell) append('\t')
            else if (current.block !== previous.block && !parts.at(-1)?.endsWith('\n')) append('\n')
        }
        append(value)
        previous = current
    }
    if (failure) return { failure }
    const text = parts.join('').trim()
    if (!text) return
    let points = 0
    for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index)
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = text.charCodeAt(++index)
            if (!(next >= 0xdc00 && next <= 0xdfff)) return { failure: 'unicode' }
        } else if (code >= 0xdc00 && code <= 0xdfff) return { failure: 'unicode' }
        if (++points > RESULT_SELECTION_LIMIT) return { failure: 'limit' }
    }
    if (text.length > RESULT_SELECTION_LIMIT * 2) return { failure: 'limit' }
    return { text, key: `${start}:${range.startOffset}:${end}:${range.endOffset}`, range: range.cloneRange() }
}
