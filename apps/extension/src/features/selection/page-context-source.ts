import type { PageContextData, PageContextFailure, PageContextPreparation, PageContextSource } from './page-context-api'
import { IGNORE_ATTRIBUTE, isTextControl, normalizeSelectionText, takePageContextCapture, type PageContextCapture, type SelectionSnapshot } from './selection-snapshot'
import { normalizePageContextText } from './page-context-text'

const blocks = new Set(['P', 'LI', 'DT', 'DD', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'FIGCAPTION', 'BLOCKQUOTE', 'PRE', 'DIV'])
const skipped = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'IFRAME', 'FRAME', 'CANVAS', 'SVG', 'MATH', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'])
interface ReadOptions { ownHostTagNames: readonly string[] }
interface SourceOptions extends ReadOptions { isAllowed: () => boolean }
interface ContextRead { element: Element; data: PageContextData }

function hidden(element: Element, options: ReadOptions, control = false): boolean {
    if ((!control && skipped.has(element.tagName.toUpperCase())) || element.hasAttribute(IGNORE_ATTRIBUTE)
        || options.ownHostTagNames.includes(element.tagName.toLowerCase()) || element.hasAttribute('hidden') || element.hasAttribute('inert')
        || element.getAttribute('aria-hidden') === 'true' || element.getAttribute('contenteditable') !== null && element.getAttribute('contenteditable') !== 'false') return true
    const style = element.ownerDocument.defaultView?.getComputedStyle(element)
    return style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse' || style?.contentVisibility === 'hidden'
}

/** Check all composed ancestors, but choose a block only inside the captured tree. */
function passage(node: Node, root: Node, options: ReadOptions, control = false): Element | PageContextFailure {
    let current: Node | null = node instanceof Element ? node : node.parentNode
    let result: Element | undefined = control && node instanceof Element ? node : undefined, depth = 0
    while (current) {
        if (++depth > 32) return 'too-large'
        if (current instanceof Element) {
            if (hidden(current, options, control && current === node)) return 'unavailable'
            if (!result && current.getRootNode() === root && blocks.has(current.tagName.toUpperCase())) result = current
        }
        const parent: Node | null = current.parentNode
        current = parent instanceof ShadowRoot ? parent.host : parent
    }
    return result ?? 'unavailable'
}

function connected(capture: PageContextCapture): boolean {
    const nodes = capture.kind === 'page' ? [capture.start, capture.end] : [capture.selection.control]
    return capture.document === document && !(capture.root instanceof ShadowRoot && capture.root.mode !== 'open')
        && nodes.every(node => node.isConnected && node.ownerDocument === capture.document && node.getRootNode() === capture.root)
}

function read(capture: PageContextCapture, options: ReadOptions): ContextRead | PageContextFailure {
    if (!connected(capture)) return 'changed'
    if (capture.document.designMode?.toLowerCase() === 'on') return 'unavailable'
    if (capture.kind === 'control') {
        const { control, value, start, end } = capture.selection
        if (!isTextControl(control) || control.matches(':disabled')) return 'unavailable'
        const scope = passage(control, capture.root, options, true)
        if (typeof scope === 'string') return scope
        if (value.length > 8192) return 'too-large'
        if (control.value !== value || control.selectionStart !== start || control.selectionEnd !== end) return 'changed'
        const data = normalizePageContextText([value], start, end, capture.term)
        return typeof data === 'string' ? data : { element: control, data }
    }
    const block = passage(capture.start, capture.root, options), last = passage(capture.end, capture.root, options)
    if (typeof block === 'string') return block
    if (typeof last === 'string') return last
    if (block !== last) return 'unavailable'
    const fragments: string[] = []
    let nodes = 0, readUnits = 0, outputUnits = 0, start = -1, end = -1
    const boundary = (node: Node, offset: number): void => {
        if (node === capture.start && offset === capture.startOffset) start = outputUnits
        if (node === capture.end && offset === capture.endOffset) end = outputUnits
    }
    const append = (text: string): void => { fragments.push(text); outputUnits += text.length }
    const visit = (node: Node): PageContextFailure | undefined => {
        if (++nodes > 256) return 'too-large'
        if (node instanceof Text) {
            const length = node.length
            if (readUnits + length > 8192) return 'too-large'
            readUnits += length
            if (node === capture.start && capture.startOffset <= length) start = outputUnits + capture.startOffset
            if (node === capture.end && capture.endOffset <= length) end = outputUnits + capture.endOffset
            append(node.data)
        } else if (node instanceof Element) {
            const tag = node.tagName.toUpperCase()
            if (node !== block && blocks.has(tag)) return 'unavailable'
            if (node !== block && hidden(node, options)) { append('\n'); return }
            if (tag === 'BR') { boundary(node, 0); append('\n'); return }
            let index = 0
            for (let child = node.firstChild; child; child = child.nextSibling) {
                boundary(node, index++)
                const failure = visit(child)
                if (failure) return failure
            }
            boundary(node, index)
        } else append('\n')
        return undefined
    }
    const failure = visit(block)
    if (failure) return failure
    if (start >= 0 && end > start && normalizeSelectionText(fragments.join('').slice(start, end)) !== capture.term) return 'changed'
    const data = normalizePageContextText(fragments, start, end, capture.term)
    return typeof data === 'string' ? data : { element: block, data }
}

/** One source owns its proof and at most one preview. No default extraction. */
export function createPageContextSource(snapshot: SelectionSnapshot, options: SourceOptions): PageContextSource | undefined {
    let capture = takePageContextCapture(snapshot)
    if (!capture) return
    const kind = capture.kind
    const readOptions = { ownHostTagNames: [...options.ownHostTagNames] }
    let permission: SourceOptions['isAllowed'] | undefined = options.isAllowed
    let active: PageContextPreparation | undefined
    const allowed = (): boolean => { try { return !!capture && capture.document.visibilityState !== 'hidden' && permission?.() === true } catch { return false } }
    const inspect = (): ContextRead | PageContextFailure => {
        if (!capture || !allowed()) return 'changed'
        try { return read(capture, readOptions) } catch { return 'unavailable' }
    }
    return {
        revoke() { active?.cancel(); capture = undefined; permission = undefined },
        prepare(invalidated) {
            active?.cancel()
            const initial = inspect()
            if (typeof initial === 'string') return initial
            const preview = { text: initial.data.text, contextualLookup: { ...initial.data.contextualLookup } }
            let observer: MutationObserver | undefined, stale = false, consumed = false, notify = invalidated
            const cleanups: (() => void)[] = []
            const detach = (): void => { observer?.disconnect(); observer = undefined; cleanups.splice(0).forEach(cleanup => cleanup()) }
            const invalidate = (): void => {
                if (consumed || stale) return
                stale = true; detach()
                const callback = notify; notify = undefined
                try { callback?.() } catch { /* A presentation callback cannot preserve a stale ticket. */ }
            }
            const current = (): boolean => {
                if (consumed || stale || active !== preparation) return false
                if (observer?.takeRecords().length || !capture || !allowed() || !connected(capture)) invalidate()
                return !consumed && !stale && active === preparation
            }
            const preparation: PageContextPreparation = {
                ...preview, contextualLookup: { ...preview.contextualLookup }, kind, current,
                cancel() { if (consumed) return; consumed = true; detach(); notify = undefined; if (active === preparation) active = undefined },
                confirm() {
                    const valid = current()
                    preparation.cancel()
                    if (!valid) return 'changed'
                    const next = inspect()
                    if (typeof next === 'string') return next
                    return next.data.text === preview.text && next.data.contextualLookup.start === preview.contextualLookup.start
                        && next.data.contextualLookup.end === preview.contextualLookup.end
                        ? { text: preview.text, contextualLookup: { ...preview.contextualLookup } } : 'changed'
                },
            }
            active = preparation
            try {
                observer = new MutationObserver(invalidate)
                observer.observe(initial.element, { subtree: true, childList: true, characterData: true, attributes: true })
                const parent = initial.element.parentNode
                if (parent && parent !== document) observer.observe(parent, { childList: true })
                if (kind === 'control') {
                    for (const event of ['input', 'change', 'compositionstart']) {
                        initial.element.addEventListener(event, invalidate)
                        cleanups.push(() => initial.element.removeEventListener(event, invalidate))
                    }
                }
            } catch { preparation.cancel(); return 'unavailable' }
            return preparation
        },
    }
}
