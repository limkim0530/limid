/**
 * Selection snapshot: what the Content Kernel captures from the page and
 * hands to the Quick UI. Pure functions over DOM values so they can be tested
 * with jsdom without a full detector.
 */
export interface SelectionRect {
    left: number
    top: number
    right: number
    bottom: number
    width: number
    height: number
}

export interface SelectionSnapshot {
    text: string
    rect: SelectionRect
    capturedAt: number
}

/** Kernel-only association; public snapshots never carry DOM references or the surrounding field value. */
export interface CapturedControlSelection {
    control: TextControl
    value: string
    start: number
    end: number
}

const controlSelections = new WeakMap<SelectionSnapshot, CapturedControlSelection>()

/** Display-only release point. It never replaces page source geometry or travels with snapshot clones. */
interface PointerPoint { x: number; y: number }
// Chrome may end a document range at the empty shadow host when a drag crosses the card.
const hostRanges = new WeakMap<SelectionSnapshot, Range>()
const triggerPointers = new WeakMap<SelectionSnapshot, PointerPoint>()

export type PageContextCapture = { term: string; document: Document; root: Node } & (
    { kind: 'page'; start: Node; startOffset: number; end: Node; endOffset: number } |
    { kind: 'control'; selection: CapturedControlSelection }
)
const pageContextCaptures = new WeakMap<SelectionSnapshot, PageContextCapture>()

/** Only fixed endpoints are captured. No neighbor text, observer or tree scan. */
export function isPageContextTerm(text: string): boolean {
    return !!text && text === text.trim() && text.length <= 200 && Array.from(text).length <= 100
        && /[\p{L}\p{N}]/u.test(text) && !/[\r\n\u2028\u2029]/u.test(text)
}

/** Transfer the proof once; retained snapshots and entry clones cannot recreate it. */
export function takePageContextCapture(snapshot: SelectionSnapshot): PageContextCapture | undefined {
    const capture = pageContextCaptures.get(snapshot)
    pageContextCaptures.delete(snapshot)
    return capture?.term === snapshot.text ? capture : undefined
}

export function capturedControlSelection(snapshot: SelectionSnapshot): CapturedControlSelection | undefined {
    return controlSelections.get(snapshot)
}

/** Collapse CRLF/CR to LF and trim outer whitespace; internal spaces untouched. */
export function normalizeSelectionText(raw: string): string {
    return raw.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim()
}

export function toSelectionRect(rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }): SelectionRect {
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
}

/**
 * Prefer the last non-empty client rect for page source proof and Quick card
 * placement. The trigger has a separate release anchor; fall back to the bounding rect.
 */
export function pickAnchorRect(range: Pick<Range, 'getClientRects' | 'getBoundingClientRect'>): SelectionRect | undefined {
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0)
    const last = rects.at(-1)
    if (last) {
        return toSelectionRect(last)
    }
    const bounding = range.getBoundingClientRect()
    if (bounding.width === 0 && bounding.height === 0) {
        return undefined
    }
    return toSelectionRect(bounding)
}

export const IGNORE_ATTRIBUTE = 'data-limid-ignore'

/** True when the node lives in a subtree the extension must not react to. */
export function isIgnoredNode(node: Node | null, ownHostTagNames: readonly string[]): boolean {
    let current: Node | null = node
    while (current) {
        if (current instanceof Element) {
            if (current.hasAttribute(IGNORE_ATTRIBUTE)) {
                return true
            }
            if (ownHostTagNames.includes(current.tagName.toLowerCase())) {
                return true
            }
            if (current instanceof HTMLInputElement && current.type === 'password') {
                return true
            }
        }
        const root: Node | null = current.parentNode
        if (root instanceof ShadowRoot) {
            current = root.host
        } else {
            current = root
        }
    }
    return false
}

/**
 * True when the node sits in an editable region: a contenteditable element or a `designMode` document. Walks up the
 * same way as `isIgnoredNode`, through open shadow roots; the nearest explicit `contenteditable` state decides, as
 * `isContentEditable` does (jsdom has no `isContentEditable`).
 */
export function isEditableNode(node: Node | null): boolean {
    if (node?.ownerDocument?.designMode === 'on') return true
    let current: Node | null = node
    while (current) {
        if (current instanceof HTMLElement) {
            if (current.isContentEditable) return true
            const state = current.getAttribute('contenteditable')?.toLowerCase()
            if (state === 'false') return false
            if (state === '' || state === 'true' || state === 'plaintext-only') return true
        }
        const parent: Node | null = current.parentNode
        current = parent instanceof ShadowRoot ? parent.host : parent
    }
    return false
}

/**
 * Text controls whose selection the kernel can read. Of the `<input>` types
 * that support `selectionStart` per the HTML spec, `password` is left out on
 * purpose; `email`, `number`, `date` and the rest report `null` and are never
 * considered.
 */
export type TextControl = HTMLTextAreaElement | HTMLInputElement

const TEXT_INPUT_TYPES: readonly string[] = ['text', 'search', 'url', 'tel']

export function isTextControl(element: Element | null | undefined): element is TextControl {
    if (element instanceof HTMLTextAreaElement) return true
    return element instanceof HTMLInputElement && TEXT_INPUT_TYPES.includes(element.type)
}

/**
 * The focused text control that owns a non-empty selection, or undefined. Descends open shadow roots from
 * `document.activeElement`; a control that lost focus keeps its old `selectionStart` / `selectionEnd`, so
 * focus is required, not just a range.
 */
export function resolveActiveTextControl(active: Element | null, ownHostTagNames: readonly string[]): TextControl | undefined {
    let current: Element | null = active
    while (current?.shadowRoot?.activeElement) {
        current = current.shadowRoot.activeElement
    }
    if (!isTextControl(current) || isIgnoredNode(current, ownHostTagNames)) return undefined
    const { selectionStart: start, selectionEnd: end } = current
    if (typeof start !== 'number' || typeof end !== 'number' || end <= start) return undefined
    return current
}

export interface CaptureSelectionOptions {
    ownHostTagNames: readonly string[]
    now?: () => number
    /** Detect selections inside text controls (`settings.selection.inputControls`). Default false keeps the page-only behaviour. */
    inputControls?: boolean
    /** `document.activeElement` at capture time; omitted or null means "page selection only". */
    activeElement?: Element | null
    releaseHost?: Element
    previous?: SelectionSnapshot
    /** Proved `pointerup` coordinates: display anchor for the trigger, and the original control snapshot rect. */
    pointer?: { x: number; y: number }
    /** Viewport size for clipping the control rect; defaults to `window.innerWidth` / `innerHeight`. */
    viewport?: { width: number; height: number }
}

/** The 1 × 1 rect at a pointer position; `positionNearRect` adds the gap and keeps the trigger on screen. */
function pointRect(pointer: { x: number; y: number }): SelectionRect {
    return { left: pointer.x, top: pointer.y, right: pointer.x + 1, bottom: pointer.y + 1, width: 1, height: 1 }
}

/** Only finite points inside this frame's viewport can anchor a trigger. */
function validPointer(options: CaptureSelectionOptions): PointerPoint | undefined {
    const pointer = options.pointer
    const viewport = options.viewport ?? { width: window.innerWidth, height: window.innerHeight }
    if (!pointer || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)
        || pointer.x < 0 || pointer.y < 0 || pointer.x > viewport.width || pointer.y > viewport.height) return undefined
    return { x: pointer.x, y: pointer.y }
}

/** The trigger alone consumes the release point; every other consumer keeps the source rect. */
export function selectionTriggerAnchor(snapshot: SelectionSnapshot): SelectionRect {
    const pointer = triggerPointers.get(snapshot)
    return pointer ? pointRect(pointer) : snapshot.rect
}

/**
 * True for a rect produced by `pointRect`: a pointer-anchored control snapshot. Real selection rects are at least a
 * line tall, so the kernel can hang the trigger to the bottom-right of the point instead of ending at it.
 */
export function isPointerRect(rect: SelectionRect): boolean {
    return rect.width === 1 && rect.height === 1
}

/** The part of the control's box inside the viewport, or undefined when it is scrolled out entirely. */
function visibleControlRect(control: TextControl, viewport: { width: number; height: number }): SelectionRect | undefined {
    const box = control.getBoundingClientRect()
    const left = Math.max(box.left, 0)
    const top = Math.max(box.top, 0)
    const right = Math.min(box.right, viewport.width)
    const bottom = Math.min(box.bottom, viewport.height)
    if (right <= left || bottom <= top) return undefined
    return { left, top, right, bottom, width: right - left, height: bottom - top }
}

/**
 * Snapshot from `selectionStart` / `selectionEnd`. A control's selection has no
 * client rects, so the rect is the pointer position when a mouse selection
 * supplied one, otherwise the control's viewport-clipped box (keyboard
 * selections, context menu, command).
 */
export function captureControlSelection(control: TextControl, options: CaptureSelectionOptions): SelectionSnapshot | undefined {
    const { selectionStart: start, selectionEnd: end } = control
    if (typeof start !== 'number' || typeof end !== 'number' || end <= start) return undefined
    const text = normalizeSelectionText(control.value.slice(start, end))
    if (text.length === 0) return undefined
    const pointer = validPointer(options)
    const rect = pointer ? pointRect(pointer) : visibleControlRect(control, options.viewport ?? { width: window.innerWidth, height: window.innerHeight })
    if (!rect) return undefined
    const snapshot = { text, rect, capturedAt: (options.now ?? Date.now)() }
    if (pointer) triggerPointers.set(snapshot, pointer)
    const captured = { control, value: control.value, start, end }
    controlSelections.set(snapshot, captured)
    if (isTextControl(control) && isPageContextTerm(text)) pageContextCaptures.set(snapshot, { kind: 'control', term: text,
        document: control.ownerDocument, root: control.getRootNode(), selection: captured })
    return snapshot
}

/**
 * Read the live selection into a snapshot, or undefined when nothing usable is selected.
 * A focused text control is checked first: while it owns a selection,
 * `document.getSelection()` reports a collapsed range, so the page path could never
 * match anyway; with the switch off the page path is all there is.
 */
export function captureSelection(selection: Selection | null, options: CaptureSelectionOptions): SelectionSnapshot | undefined {
    if (options.inputControls) {
        const control = resolveActiveTextControl(options.activeElement ?? null, options.ownHostTagNames)
        if (control) return captureControlSelection(control, options)
    }
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        return undefined
    }
    const text = normalizeSelectionText(selection.toString())
    if (text.length === 0) {
        return undefined
    }
    if (isIgnoredNode(selection.anchorNode, options.ownHostTagNames)) return undefined
    const range = selection.getRangeAt(selection.rangeCount - 1)
    const focus = selection.focusNode
    const hostBoundary = focus instanceof Element && options.ownHostTagNames.includes(focus.localName)
    if (hostBoundary) {
        // No descendants or shadow text. Only a matching release or its live range recheck qualifies.
        if (focus.hasChildNodes() || focus.hasAttribute(IGNORE_ATTRIBUTE) || isIgnoredNode(focus.parentNode, options.ownHostTagNames)
            || selection.rangeCount !== 1
            || (focus !== options.releaseHost && (options.previous?.text !== text || hostRanges.get(options.previous) !== range))) return undefined
    } else if (isIgnoredNode(focus, options.ownHostTagNames)) return undefined
    const rect = pickAnchorRect(range)
    if (!rect) {
        return undefined
    }
    const snapshot = { text, rect, capturedAt: (options.now ?? Date.now)() }
    const pointer = validPointer(options)
    if (hostBoundary) hostRanges.set(snapshot, range)
    if (pointer) triggerPointers.set(snapshot, pointer)
    if (selection instanceof Selection && selection.rangeCount === 1 && !range.collapsed && isPageContextTerm(text) && range.startContainer instanceof Node && range.endContainer instanceof Node
        && range.startContainer.ownerDocument && range.startContainer.getRootNode() === range.endContainer.getRootNode()) {
        pageContextCaptures.set(snapshot, { kind: 'page', term: text, document: range.startContainer.ownerDocument,
            root: range.startContainer.getRootNode(), start: range.startContainer, startOffset: range.startOffset,
            end: range.endContainer, endOffset: range.endOffset })
    }
    return snapshot
}
