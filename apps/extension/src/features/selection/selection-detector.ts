import { isControlClick } from '../../ui/control-click'
import { captureSelection, isEditableNode, resolveActiveTextControl, type SelectionSnapshot, type TextControl } from './selection-snapshot'

const NAVIGATION_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']
/** Ctrl+A with Caps Lock on reports `A`; a layout without Latin letters reports its own letter, such as `ф`. */
const isSelectAllKey = (event: KeyboardEvent): boolean => event.key === 'a' || event.key === 'A' || event.code === 'KeyA' && event.key > '\x7f'

/** How a reported selection came about; translate on selection decides from it. */
export interface SelectionGesture {
    /** A pointer release (mouse, touch or pen) or a debounced keyboard selection. */
    source: 'pointer' | 'keyboard'
    /**
     * Pointer only: the selection differs from the one at the press, so this is not a click on an existing selection
     * or on a page control that keeps it. A release without a press seen on the page counts as unchanged; keyboard
     * selections report true.
     */
    changed: boolean
    /** Pointer only: the press was the second click of a double click. */
    doubleClick: boolean
    /** The page selection starts or ends inside an editable region (contenteditable, designMode). */
    editable: boolean
}

export interface SelectionDetectorOptions {
    ownHostTagNames: readonly string[]
    onSelection: (snapshot: SelectionSnapshot, gesture: SelectionGesture) => void
    /** Fired when the selection collapses or the viewport moves; the trigger should hide. */
    onClear: () => void
    /**
     * Any press on the page outside our own hosts; a pending translate-on-selection gives way to it. `primary` is false for secondary mouse buttons, whose release never reports a selection.
     */
    onPress?: (primary: boolean) => void
    /** Debounce for keyboard selection (Shift+Arrow) in ms. */
    keyboardDebounceMs?: number
    target?: Document
    getSelection?: () => Selection | null
    now?: () => number
    /** Detect selections inside text controls; read live so a site-policy refresh takes effect without restarting the detector. */
    inputControls?: () => boolean
    /** Defaults to the target document's `activeElement`. */
    getActiveElement?: () => Element | null
    /** Captures the current page intent; a later visible/focus return must not revive this gesture. */
    captureGestureOwner?: (intent: 'pointer' | 'release' | 'keyboard') => () => boolean
    /** Viewport size for clipping a control's rect; defaults to the window's inner size. */
    viewport?: () => { width: number; height: number }
}

/**
 * Whether there is nothing selected, by the same rules `captureSelection` uses:
 * a focused text control that owns a selection is never collapsed, even though
 * Chrome reports the document selection as collapsed while a control has focus;
 * otherwise the page selection decides.
 */
export function isSelectionCollapsed(selection: Selection | null, activeElement: Element | null, ownHostTagNames: readonly string[], inputControls: boolean): boolean {
    if (inputControls && resolveActiveTextControl(activeElement, ownHostTagNames)) {
        return false
    }
    return !selection || selection.isCollapsed
}

/**
 * Listens for mouse and keyboard selections.
 *
 * - `pointerup` finalises mouse/touch selections; its proved position anchors
 *   the trigger without replacing page source geometry. The selection at the
 *   matching `pointerdown` and the click count of its `mousedown` tell a new
 *   selection from a click, and a double click from the rest.
 * - `keyup` (debounced) finalises keyboard selections. macOS reports no
 *   `keyup` for a key pressed with Command, so after Cmd+A or
 *   Cmd+Shift+Arrow the release of Command does.
 * - `selectionchange` only tracks whether the selection collapsed so the
 *   trigger can be hidden; it never renders on its own.
 * - `scroll`/`resize` clear the trigger; the Quick UI card is not affected.
 * - Gestures starting on our own hosts (trigger, card) are never page
 *   selections.
 */
export function startSelectionDetector(options: SelectionDetectorOptions): () => void {
    const doc = options.target ?? document
    const getSelection = options.getSelection ?? (() => doc.getSelection())
    const getActiveElement = options.getActiveElement ?? (() => doc.activeElement)
    const inputControls = options.inputControls ?? (() => false)
    const debounceMs = options.keyboardDebounceMs ?? 150
    let keyboardTimer: ReturnType<typeof setTimeout> | undefined
    let lastText = ''
    let live = true
    let releaseSerial = 0
    /** The latest pointer release or keyboard selection. */
    let latest: { serial: number; timeStamp: number } | undefined
    const captureOwner = (intent: 'pointer' | 'release' | 'keyboard'): (() => boolean) => {
        const current = options.captureGestureOwner?.(intent) ?? (() => true)
        return () => live && current()
    }

    const emit = (gesture: Omit<SelectionGesture, 'editable'>, pointer?: { x: number; y: number }, releaseHost?: Element): void => {
        const selection = getSelection()
        const snapshot = captureSelection(selection, {
            ownHostTagNames: options.ownHostTagNames,
            inputControls: inputControls(),
            activeElement: getActiveElement(),
            ...(options.now ? { now: options.now } : {}),
            ...(releaseHost ? { releaseHost } : {}),
            ...(pointer ? { pointer } : {}),
            ...(options.viewport ? { viewport: options.viewport() } : {}),
        })
        if (!snapshot) {
            if (lastText) {
                lastText = ''
                options.onClear()
            }
            return
        }
        lastText = snapshot.text
        const editable = !!selection && (isEditableNode(selection.anchorNode) || isEditableNode(selection.focusNode))
        options.onSelection(snapshot, { ...gesture, editable })
    }

    // `composedPath()` sees through the closed/open shadow roots the hosts wrap their UI in; the host element itself is on the path.
    const isFromOwnHost = (event: Event, ownHostTagNames: readonly string[]): boolean =>
        event.composedPath().some((node) => node instanceof Element && ownHostTagNames.includes(node.tagName.toLowerCase()))

    /** The focused text control's selection at this instant, to tell a mouse-made range from one the keyboard changed since. */
    interface ControlRange { control: TextControl; value: string; start: number | null; end: number | null }
    const readControlRange = (): ControlRange | undefined => {
        const control = resolveActiveTextControl(getActiveElement(), options.ownHostTagNames)
        return control ? { control, value: control.value, start: control.selectionStart, end: control.selectionEnd } : undefined
    }
    const sameControlRange = (a: ControlRange | undefined, b: ControlRange | undefined): boolean => {
        if (!a || !b) return a === b
        return a.control === b.control && a.value === b.value && a.start === b.start && a.end === b.end
    }

    /** The selection's end points (a text control's range when it owns the selection); undefined while nothing is selected. */
    type Signature = { control: ControlRange } | { anchor: Node | null; anchorOffset: number; focus: Node | null; focusOffset: number; ranges: number } | undefined
    const readSignature = (): Signature => {
        const control = inputControls() ? readControlRange() : undefined
        if (control) return { control }
        const selection = getSelection()
        if (!selection || selection.isCollapsed) return undefined
        return { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset, focus: selection.focusNode, focusOffset: selection.focusOffset, ranges: selection.rangeCount }
    }
    const sameSignature = (a: Signature, b: Signature): boolean => {
        if (!a || !b) return a === b
        if ('control' in a || 'control' in b) return 'control' in a && 'control' in b && sameControlRange(a.control, b.control)
        return a.anchor === b.anchor && a.anchorOffset === b.anchorOffset && a.focus === b.focus && a.focusOffset === b.focusOffset && a.ranges === b.ranges
    }

    /** The primary press in progress: the selection before it and its click count. */
    let press: { pointerId: number; signature: Signature; clicks: number; current: () => boolean } | undefined

    // Keep a cancelled or UI-origin gesture distinct from a standalone page release.
    let ignoredPointer: number | undefined
    /** Owner of a selection key pressed with Command whose release has not been seen. */
    let commandSelection: (() => boolean) | undefined
    const onPointerDown = (event: PointerEvent): void => {
        press = undefined
        releaseSerial += 1
        ignoredPointer = undefined
        if (isFromOwnHost(event, options.ownHostTagNames)) {
            ignoredPointer = event.pointerId
            return
        }
        if (keyboardTimer) clearTimeout(keyboardTimer)
        commandSelection = undefined
        const controlClick = isControlClick(event)
        if (controlClick) ignoredPointer = event.pointerId
        const primary = !controlClick && (event.button === 0 || event.pointerType !== 'mouse')
        options.onPress?.(primary)
        if (primary && event.isPrimary) {
            press = { pointerId: event.pointerId, signature: readSignature(), clicks: 1, current: captureOwner('pointer') }
        }
    }

    // Pointer events carry no click count; the compatibility `mousedown` that follows the press does.
    const onMouseDown = (event: MouseEvent): void => {
        if (press && !isFromOwnHost(event, options.ownHostTagNames)) press.clicks = event.detail
    }

    const onPointerUp = (event: PointerEvent): void => {
        if (ignoredPointer !== undefined && ignoredPointer === event.pointerId) {
            ignoredPointer = undefined
            return
        }
        const pressed = press?.pointerId === event.pointerId ? press : undefined
        press = undefined
        if (event.button !== 0 && event.pointerType === 'mouse') return
        // A page drag can end over a pinned card. Host clicks and card gestures never qualify.
        const overHost = isFromOwnHost(event, options.ownHostTagNames)
        if (overHost && (!pressed || !event.isPrimary || event.button !== 0 || !pressed.current())) return
        // Let the browser finish updating selection first, but prove that the deferred snapshot still
        // has this release's page endpoints or control/value/range before associating the point.
        const releaseHost = overHost && event.target instanceof Element ? event.target : undefined
        const pointer = { x: event.clientX, y: event.clientY }
        const signatureAtRelease = readSignature()
        const current = pressed?.current ?? captureOwner('release')
        const serial = ++releaseSerial
        latest = { serial, timeStamp: event.timeStamp }
        setTimeout(() => {
            if (!current() || serial !== releaseSerial) return
            const signature = readSignature()
            const changed = pressed !== undefined && !sameSignature(pressed.signature, signature)
            const stable = signatureAtRelease && sameSignature(signatureAtRelease, signature)
            if (overHost && (!changed || !stable)) return
            emit({ source: 'pointer', changed, doubleClick: pressed?.clicks === 2 }, stable ? pointer : undefined, releaseHost)
        }, 0)
    }

    const onPointerCancel = (event: PointerEvent): void => {
        if (press?.pointerId === event.pointerId) {
            press = undefined
            ignoredPointer = event.pointerId
        }
    }

    const onKeyDown = (event: KeyboardEvent): void => {
        if (isFromOwnHost(event, options.ownHostTagNames)) return
        releaseSerial += 1
        if (event.metaKey && (event.shiftKey ? NAVIGATION_KEYS.includes(event.key) : isSelectAllKey(event))) commandSelection = captureOwner('keyboard')
    }

    const onKeyUp = (event: KeyboardEvent): void => {
        // Arrow keys move a focused card and operate its controls; they never select page text.
        if (isFromOwnHost(event, options.ownHostTagNames)) {
            commandSelection = undefined
            return
        }
        releaseSerial += 1
        const selects = event.shiftKey || NAVIGATION_KEYS.includes(event.key) || isSelectAllKey(event)
        const current = selects ? captureOwner('keyboard') : event.key === 'Meta' ? commandSelection : undefined
        if (!current) return
        commandSelection = undefined
        if (keyboardTimer) {
            clearTimeout(keyboardTimer)
        }
        keyboardTimer = setTimeout(() => {
            if (!current()) return
            latest = { serial: releaseSerial, timeStamp: performance.now() }
            emit({ source: 'keyboard', changed: true, doubleClick: false })
        }, debounceMs)
    }

    // Never calls `captureSelection` here: it fires on every step of a drag and would read layout each time.
    const onSelectionChange = (): void => {
        if (isSelectionCollapsed(getSelection(), getActiveElement(), options.ownHostTagNames, inputControls())) {
            releaseSerial += 1
            if (lastText) {
                lastText = ''
                options.onClear()
            }
        }
    }

    const onViewportChange = (event: Event): void => {
        // A scroll event can arrive after a later release, or after the keyboard selection that caused it was
        // reported. Its old coordinates were already in effect then, so it cannot clear the new intent.
        if (latest?.serial === releaseSerial && event.timeStamp < latest.timeStamp) return
        releaseSerial += 1
        if (lastText) {
            lastText = ''
            options.onClear()
        }
    }

    doc.addEventListener('pointerdown', onPointerDown, true)
    doc.addEventListener('mousedown', onMouseDown, true)
    doc.addEventListener('pointercancel', onPointerCancel, true)
    doc.addEventListener('pointerup', onPointerUp, true)
    doc.addEventListener('keydown', onKeyDown, true)
    doc.addEventListener('keyup', onKeyUp, true)
    doc.addEventListener('selectionchange', onSelectionChange)
    doc.defaultView?.addEventListener('scroll', onViewportChange, { passive: true, capture: true })
    doc.defaultView?.addEventListener('resize', onViewportChange, { passive: true })

    return () => {
        live = false
        releaseSerial += 1
        if (keyboardTimer) {
            clearTimeout(keyboardTimer)
        }
        doc.removeEventListener('pointerdown', onPointerDown, true)
        doc.removeEventListener('mousedown', onMouseDown, true)
        doc.removeEventListener('pointercancel', onPointerCancel, true)
        doc.removeEventListener('pointerup', onPointerUp, true)
        doc.removeEventListener('keydown', onKeyDown, true)
        doc.removeEventListener('keyup', onKeyUp, true)
        doc.removeEventListener('selectionchange', onSelectionChange)
        doc.defaultView?.removeEventListener('scroll', onViewportChange, { capture: true })
        doc.defaultView?.removeEventListener('resize', onViewportChange)
    }
}
