import { findWordSegment, type WordSegment } from '@limid/core/word-lookup'

export interface WordHit extends WordSegment { node: Text; rect: DOMRect; x: number; y: number }
export const WORD_LEAF_LIMIT = 8192
export const WORD_RECT_LIMIT = 256
const BLOCK = new Set(['P', 'DIV', 'LI', 'TH', 'TD', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'])
const FORBIDDEN = 'a,button,input,textarea,select,code,pre,[contenteditable]:not([contenteditable="false"]),[data-ai-math]'
const hits = (rect: DOMRect, x: number, y: number): boolean => rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
function rectangles(range: Range): DOMRect[] | undefined {
    const list = range.getClientRects()
    return list.length <= WORD_RECT_LIMIT ? Array.from(list) : undefined
}
function split(text: string, offset: number): boolean { return /[\uD800-\uDBFF]/.test(text[offset - 1] ?? '') && /[\uDC00-\uDFFF]/.test(text[offset] ?? '') }

/** Check only inline neighbours in this block; never accept a formatted half-word. */
function completeAtBoundary(node: Text, start: number, end: number): boolean {
    const adjacent = (direction: -1 | 1): string | undefined => {
        let cursor: Node = node
        for (let steps = 0; steps < 64; steps += 1) {
            const sibling = direction === -1 ? cursor.previousSibling : cursor.nextSibling
            if (sibling) {
                cursor = sibling
                for (; steps < 64 && cursor.nodeType !== Node.TEXT_NODE; steps += 1) {
                    if (cursor instanceof Element && (BLOCK.has(cursor.tagName) || cursor.tagName === 'BR')) return ''
                    const child = direction === -1 ? cursor.lastChild : cursor.firstChild
                    if (!child) break
                    cursor = child
                }
                if (cursor.nodeType === Node.TEXT_NODE && cursor.textContent) return direction === -1 ? Array.from(cursor.textContent).at(-1) : Array.from(cursor.textContent)[0]
            } else {
                const parent = cursor.parentNode
                if (!parent || parent instanceof Element && BLOCK.has(parent.tagName)) return ''
                cursor = parent
            }
        }
        return undefined
    }
    for (const direction of [-1, 1] as const) {
        if (direction === -1 ? start !== 0 : end !== node.length) continue
        const neighbour = adjacent(direction)
        if (neighbour === undefined || /[\p{L}\p{M}\p{N}]/u.test(neighbour)) return false
    }
    return true
}

function nativeOffset(node: Text, x: number, y: number): number | undefined {
    const document = node.ownerDocument
    const api = document as unknown as { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number, options?: { shadowRoots: ShadowRoot[] }) => { offsetNode: Node; offset: number } | null }
    const root = node.getRootNode()
    try {
        const caret = api.caretPositionFromPoint?.(x, y, root instanceof ShadowRoot ? { shadowRoots: [root] } : undefined)
        if (caret?.offsetNode === node) return caret.offset
        const range = api.caretRangeFromPoint?.(x, y)
        if (range?.startContainer === node) return range.startOffset
    } catch { /* Bounded Range fallback also supports Chrome 116 and Shadow roots. */ }
    return undefined
}

/** At most twenty range probes; surrogate midpoints are moved to a code-point boundary. */
function rangeOffset(node: Text, x: number, y: number): number | undefined {
    if (node.length > WORD_LEAF_LIMIT) return undefined
    let low = 0, high = node.length
    const range = node.ownerDocument.createRange()
    for (let probes = 0; probes < 20 && low < high; probes += 1) {
        let mid = Math.floor((low + high) / 2)
        if (split(node.data, mid)) mid -= 1
        if (mid <= low) {
            const end = low + (split(node.data, low + 1) ? 2 : 1)
            range.setStart(node, low); range.setEnd(node, Math.min(end, node.length))
            return rectangles(range)?.some(rect => hits(rect, x, y)) ? low : undefined
        }
        range.setStart(node, low); range.setEnd(node, mid)
        const left = rectangles(range)
        if (!left) return undefined
        if (left.some(rect => hits(rect, x, y))) high = mid
        else low = mid
    }
    return undefined
}

export function wordHitAt(root: HTMLElement, leaf: Element, x: number, y: number): WordHit | undefined {
    if (!root.isConnected || !root.contains(leaf) || !leaf.matches('[data-ai-word-text]') || leaf.closest(FORBIDDEN)
        || leaf.childNodes.length !== 1 || leaf.firstChild?.nodeType !== Node.TEXT_NODE) return undefined
    const node = leaf.firstChild as Text
    try {
        const offset = nativeOffset(node, x, y) ?? rangeOffset(node, x, y)
        if (offset === undefined) return undefined
        // A native caret can be at the trailing edge of a word. Geometry still decides which word was hit.
        for (const position of [offset, offset - 1]) {
            const word = findWordSegment(node.data, position)
            if (!word || !completeAtBoundary(node, word.start, word.end)) continue
            const range = node.ownerDocument.createRange()
            range.setStart(node, word.start); range.setEnd(node, word.end)
            const rect = rectangles(range)?.find(rect => hits(rect, x, y))
            if (rect) return { ...word, node, rect, x, y }
        }
    } catch { /* Geometry or detached nodes fail closed. */ }
    return undefined
}

export function sameWordHit(a: WordHit | undefined, b: WordHit): boolean {
    return a?.node === b.node && a.start === b.start && a.end === b.end && a.term === b.term
}

export function currentWordHit(root: HTMLElement, hit: WordHit): boolean {
    const parent = hit.node.parentElement
    return !!parent && hit.node.isConnected && hit.node.data.slice(hit.start, hit.end) === hit.term
        && sameWordHit(wordHitAt(root, parent, hit.x, hit.y), hit)
}
