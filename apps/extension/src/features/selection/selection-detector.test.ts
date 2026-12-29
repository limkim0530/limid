import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isSelectionCollapsed, startSelectionDetector, type SelectionGesture } from './selection-detector'
import { selectionTriggerAnchor, type SelectionSnapshot } from './selection-snapshot'

/**
 * jsdom has no layout and no real selection, so the detector gets a fake
 * `getSelection` whose geometry is fixed; only the event routing is under test.
 */
const OWN_HOSTS = ['limid-trigger', 'limid-quick-ui']

function rect(left: number, top: number, width: number, height: number): DOMRect {
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }
}

function pageSelection(text: string): Selection {
    const rects = [rect(10, 20, 100, 16)]
    const list = { length: 1, item: (i: number) => rects[i] ?? null, 0: rects[0], [Symbol.iterator]: function* () { yield* rects } } as unknown as DOMRectList
    return {
        isCollapsed: false,
        rangeCount: 1,
        toString: () => text,
        anchorNode: document.getElementById('para'),
        focusNode: document.getElementById('para'),
        getRangeAt: () => ({ getClientRects: () => list, getBoundingClientRect: () => rects[0] }),
    } as unknown as Selection
}

/** jsdom's PointerEvent lacks `button`/`pointerType`; a MouseEvent with the pointer fields carries the same information. */
function pointerUp(target: EventTarget, init: { button?: number; pointerType?: string; pointerId?: number; x?: number; y?: number; timeStamp?: number } = {}): void {
    const event = new MouseEvent('pointerup', { bubbles: true, composed: true, cancelable: true, button: init.button ?? 0, clientX: init.x ?? 0, clientY: init.y ?? 0 })
    Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' })
    if (init.pointerId !== undefined) Object.defineProperty(event, 'pointerId', { value: init.pointerId })
    if (init.timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: init.timeStamp })
    target.dispatchEvent(event)
}

let stop: (() => void) | undefined
let selections: string[]
let clears: number

beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = '<p id="para">The quick brown fox</p><limid-trigger id="trigger"></limid-trigger><limid-quick-ui id="card"></limid-quick-ui><my-widget id="widget"></my-widget>'
    selections = []
    clears = 0
    stop = startSelectionDetector({
        ownHostTagNames: OWN_HOSTS,
        onSelection: (snapshot) => selections.push(snapshot.text),
        onClear: () => { clears += 1 },
        getSelection: () => pageSelection('The quick brown fox'),
    })
})

afterEach(() => {
    stop?.()
    vi.useRealTimers()
    document.body.innerHTML = ''
})

/** Mounts a button inside the host's shadow root, like the trigger and the card do. */
function shadowButton(hostId: string): HTMLButtonElement {
    const host = document.getElementById(hostId)
    if (!host) throw new Error(`host ${hostId} missing`)
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    const button = document.createElement('button')
    shadow.append(button)
    return button
}

describe('startSelectionDetector pointerup routing', () => {
    it('emits the page selection after a pointerup on page content', () => {
        pointerUp(document.getElementById('para') ?? document.body)
        expect(selections).toEqual([])
        vi.runAllTimers()
        expect(selections).toEqual(['The quick brown fox'])
    })

    it('ignores a pointerup that originates inside the trigger or the card, even from within their shadow roots', () => {
        pointerUp(shadowButton('trigger'))
        pointerUp(shadowButton('card'))
        pointerUp(document.getElementById('card') ?? document.body)
        vi.runAllTimers()
        expect(selections).toEqual([])
        expect(clears).toBe(0)
    })

    it('still emits for custom elements that are not our hosts', () => {
        pointerUp(shadowButton('widget'))
        vi.runAllTimers()
        expect(selections).toEqual(['The quick brown fox'])
    })

    it('keeps ignoring secondary mouse buttons and stops listening after teardown', () => {
        pointerUp(document.body, { button: 2 })
        vi.runAllTimers()
        expect(selections).toEqual([])
        stop?.()
        stop = undefined
        pointerUp(document.body)
        vi.runAllTimers()
        expect(selections).toEqual([])
    })

    it('drops a pointer capture already queued when its detector is retired', () => {
        pointerUp(document.body)
        stop?.()
        stop = undefined
        vi.runAllTimers()
        expect(selections).toEqual([])
    })

    for (const suspension of ['before-release', 'after-release'] as const) {
        it(`does not revive an old pointer on return after suspension ${suspension}`, () => {
            stop?.()
            let active = true, owner = {}
            stop = startSelectionDetector({
                ownHostTagNames: OWN_HOSTS,
                getSelection: () => pageSelection('The quick brown fox'),
                onSelection: snapshot => selections.push(snapshot.text),
                onClear: () => undefined,
                captureGestureOwner: () => { const captured = owner; return () => active && captured === owner },
            })
            const press = (): void => {
                const event = new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 })
                Object.defineProperty(event, 'isPrimary', { value: true })
                Object.defineProperty(event, 'pointerType', { value: 'mouse' })
                document.body.dispatchEvent(event)
            }
            const suspendAndReturn = (): void => { active = false; owner = {}; active = true }
            press()
            if (suspension === 'before-release') suspendAndReturn()
            pointerUp(document.body)
            if (suspension === 'after-release') suspendAndReturn()
            vi.runAllTimers()
            expect(selections).toEqual([])
            press()
            pointerUp(document.body)
            vi.runAllTimers()
            expect(selections).toEqual(['The quick brown fox'])
        })
    }

    it('drops the old keyboard deadline after suspension and accepts a fresh key gesture', () => {
        stop?.()
        let owner = {}
        stop = startSelectionDetector({
            ownHostTagNames: OWN_HOSTS,
            getSelection: () => pageSelection('The quick brown fox'),
            onSelection: snapshot => selections.push(snapshot.text),
            onClear: () => undefined,
            captureGestureOwner: () => { const captured = owner; return () => captured === owner },
        })
        const key = (): void => { document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true, composed: true })) }
        key()
        owner = {}
        vi.advanceTimersByTime(150)
        expect(selections).toEqual([])
        key()
        vi.advanceTimersByTime(150)
        expect(selections).toEqual(['The quick brown fox'])
    })
})

/**
 * Text controls: while a control owns the selection, Chrome reports the
 * document selection as collapsed, so the detector must consult the control
 * itself.
 */
describe('startSelectionDetector with text controls', () => {
    const collapsedPageSelection = (): Selection => ({ isCollapsed: true, rangeCount: 1, toString: () => '', anchorNode: document.body, focusNode: document.body, getRangeAt: () => ({ getClientRects: () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () { /* empty */ } }), getBoundingClientRect: () => rect(0, 0, 0, 0) }) }) as unknown as Selection
    let rects: { left: number; top: number; right: number; bottom: number; width: number; height: number }[]
    let textarea: HTMLTextAreaElement

    function restart(inputControls: () => boolean): void {
        stop?.()
        rects = []
        stop = startSelectionDetector({
            ownHostTagNames: OWN_HOSTS,
            inputControls,
            viewport: () => ({ width: 800, height: 600 }),
            onSelection: (snapshot) => { selections.push(snapshot.text); rects.push(snapshot.rect) },
            onClear: () => { clears += 1 },
            getSelection: collapsedPageSelection,
        })
    }

    beforeEach(() => {
        document.body.innerHTML += '<textarea id="ta">Some text in a textarea</textarea>'
        textarea = document.getElementById('ta') as HTMLTextAreaElement
        Object.defineProperty(textarea, 'getBoundingClientRect', { value: () => rect(100, 100, 300, 60), configurable: true })
        textarea.focus()
        textarea.setSelectionRange(5, 9)
        restart(() => true)
    })

    function pointerUpAt(target: EventTarget, x: number, y: number): void {
        const event = new MouseEvent('pointerup', { bubbles: true, composed: true, cancelable: true, button: 0, clientX: x, clientY: y })
        Object.defineProperty(event, 'pointerType', { value: 'mouse' })
        target.dispatchEvent(event)
    }

    it('emits the control selection after a pointerup, anchored to the release point, and a later selectionchange keeps it', () => {
        pointerUpAt(textarea, 150, 130)
        vi.runAllTimers()
        expect(selections).toEqual(['text'])
        expect(rects).toEqual([{ left: 150, top: 130, right: 151, bottom: 131, width: 1, height: 1 }])
        document.dispatchEvent(new Event('selectionchange'))
        expect(clears).toBe(0)
    })

    it('anchors a keyboard selection to the control box instead', () => {
        textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', shiftKey: true, bubbles: true }))
        vi.runAllTimers()
        expect(selections).toEqual(['text'])
        expect(rects).toEqual([{ left: 100, top: 100, right: 400, bottom: 160, width: 300, height: 60 }])
    })

    it('drops a release point that no longer describes the range: a click followed at once by Shift+Arrow', () => {
        textarea.setSelectionRange(9, 9)
        pointerUpAt(textarea, 150, 130)
        // The keyboard extends the range before the deferred capture runs.
        textarea.setSelectionRange(5, 9)
        vi.runAllTimers()
        expect(selections).toEqual(['text'])
        expect(rects).toEqual([{ left: 100, top: 100, right: 400, bottom: 160, width: 300, height: 60 }])

        // A drag whose range the keyboard then grows: the point is stale for that range too.
        textarea.setSelectionRange(5, 9)
        pointerUpAt(textarea, 150, 130)
        textarea.setSelectionRange(5, 12)
        vi.runAllTimers()
        expect(selections).toEqual(['text', 'text in'])
        expect(rects[1]).toEqual({ left: 100, top: 100, right: 400, bottom: 160, width: 300, height: 60 })
    })

    it('clears once the control range collapses, or the control loses focus', () => {
        pointerUpAt(textarea, 150, 130)
        vi.runAllTimers()
        expect(selections).toEqual(['text'])
        textarea.setSelectionRange(9, 9)
        document.dispatchEvent(new Event('selectionchange'))
        expect(clears).toBe(1)

        textarea.setSelectionRange(5, 9)
        pointerUpAt(textarea, 150, 130)
        vi.runAllTimers()
        expect(selections).toEqual(['text', 'text'])
        textarea.blur()
        document.dispatchEvent(new Event('selectionchange'))
        expect(clears).toBe(2)
    })

    it('ignores the control entirely while the switch is off, without restarting the detector', () => {
        let enabled = false
        restart(() => enabled)
        pointerUpAt(textarea, 150, 130)
        textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', shiftKey: true, bubbles: true }))
        vi.runAllTimers()
        expect(selections).toEqual([])
        expect(clears).toBe(0)
        enabled = true
        pointerUpAt(textarea, 150, 130)
        vi.runAllTimers()
        expect(selections).toEqual(['text'])
        // Switched off while the trigger shows: the next selectionchange applies the page rules and clears it.
        enabled = false
        document.dispatchEvent(new Event('selectionchange'))
        expect(clears).toBe(1)
    })
})

describe('isSelectionCollapsed', () => {
    it('treats a focused text control with a range as not collapsed, everything else by the page selection', () => {
        document.body.innerHTML = '<input id="in" type="text" value="hello world"><input id="pw" type="password" value="secret">'
        const input = document.getElementById('in') as HTMLInputElement
        const collapsed = { isCollapsed: true } as Selection
        const expanded = { isCollapsed: false } as Selection
        input.focus()
        input.setSelectionRange(0, 5)
        expect(isSelectionCollapsed(collapsed, document.activeElement, OWN_HOSTS, true)).toBe(false)
        expect(isSelectionCollapsed(collapsed, document.activeElement, OWN_HOSTS, false)).toBe(true)
        expect(isSelectionCollapsed(null, document.activeElement, OWN_HOSTS, true)).toBe(false)
        input.setSelectionRange(5, 5)
        expect(isSelectionCollapsed(collapsed, document.activeElement, OWN_HOSTS, true)).toBe(true)
        expect(isSelectionCollapsed(expanded, document.activeElement, OWN_HOSTS, true)).toBe(false)
        const password = document.getElementById('pw') as HTMLInputElement
        password.focus()
        password.setSelectionRange(0, 6)
        expect(isSelectionCollapsed(collapsed, document.activeElement, OWN_HOSTS, true)).toBe(true)
        expect(isSelectionCollapsed(null, null, OWN_HOSTS, true)).toBe(true)
    })
})

describe('release ownership', () => {
    let current: Selection
    let snapshots: SelectionSnapshot[]
    const release = (): void => pointerUp(document.body, { x: 42.25, y: 30.5 })
    const press = (): void => {
        const event = new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 })
        Object.defineProperty(event, 'isPrimary', { value: true })
        Object.defineProperty(event, 'pointerType', { value: 'mouse' })
        document.body.dispatchEvent(event)
    }
    beforeEach(() => {
        stop?.()
        current = Object.assign(pageSelection('quick brown'), { anchorOffset: 4, focusOffset: 15 })
        snapshots = []
        stop = startSelectionDetector({ ownHostTagNames: OWN_HOSTS, getSelection: () => current, inputControls: () => true,
            onSelection: snapshot => snapshots.push(snapshot), onClear: () => { clears += 1 } })
    })

    it('associates the release only with unchanged page endpoints and leaves source geometry intact', () => {
        release()
        vi.advanceTimersByTime(0)
        expect(snapshots[0]!.rect).toEqual({ left: 10, top: 20, right: 110, bottom: 36, width: 100, height: 16 })
        expect(selectionTriggerAnchor(snapshots[0]!)).toEqual({ left: 42.25, top: 30.5, right: 43.25, bottom: 31.5, width: 1, height: 1 })
    })

    it('drops a point for changed page endpoints even when selected text is identical', () => {
        release()
        current = Object.assign(pageSelection('quick brown'), { anchorOffset: 8, focusOffset: 19 })
        vi.advanceTimersByTime(0)
        expect(snapshots).toHaveLength(1)
        expect(selectionTriggerAnchor(snapshots[0]!)).toBe(snapshots[0]!.rect)
    })

    it('does not lend a release to a different focused control with the same value and range', () => {
        document.body.innerHTML += '<textarea id="a">quick brown</textarea><textarea id="b">quick brown</textarea>'
        const a = document.getElementById('a') as HTMLTextAreaElement, b = document.getElementById('b') as HTMLTextAreaElement
        for (const control of [a, b]) {
            control.getBoundingClientRect = () => rect(10, 60, 200, 40)
            control.setSelectionRange(0, 5)
        }
        a.focus()
        release()
        b.focus()
        vi.advanceTimersByTime(0)
        expect(snapshots[0]!.text).toBe('quick')
        expect(selectionTriggerAnchor(snapshots[0]!)).toEqual({ left: 10, top: 60, right: 210, bottom: 100, width: 200, height: 40 })
    })

    it('does not keep a control release when the value changes without changing its range', () => {
        document.body.innerHTML += '<textarea id="a">quick brown</textarea>'
        const field = document.getElementById('a') as HTMLTextAreaElement
        field.getBoundingClientRect = () => rect(10, 60, 200, 40)
        field.focus(); field.setSelectionRange(0, 5)
        release()
        field.value = 'other brown'; field.setSelectionRange(0, 5)
        vi.advanceTimersByTime(0)
        expect(snapshots[0]!.text).toBe('other')
        expect(selectionTriggerAnchor(snapshots[0]!).width).toBe(200)
    })

    it('cancels the queued release for Shift+Arrow and respects the keyboard debounce', () => {
        release()
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
        current = Object.assign(pageSelection('quick brown f'), { anchorOffset: 4, focusOffset: 17 })
        document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
        vi.advanceTimersByTime(149)
        expect(snapshots).toHaveLength(0)
        vi.advanceTimersByTime(1)
        expect(snapshots).toHaveLength(1)
        expect(selectionTriggerAnchor(snapshots[0]!)).toBe(snapshots[0]!.rect)
    })

    it.each(['scroll', 'resize'])('does not revive a release after %s even before the first capture', event => {
        release()
        window.dispatchEvent(new Event(event))
        vi.advanceTimersByTime(0)
        expect(snapshots).toHaveLength(0)
        release(); vi.advanceTimersByTime(0)
        expect(snapshots).toHaveLength(1)
    })

    for (const type of ['scroll', 'resize']) for (const afterCapture of [false, true]) {
        it(`preserves a new release when an older ${type} is delivered ${afterCapture ? 'after' : 'before'} its capture`, () => {
            pointerUp(document.body, { x: 42.25, y: 30.5, timeStamp: 200 })
            if (afterCapture) vi.advanceTimersByTime(0)
            const old = new Event(type)
            Object.defineProperty(old, 'timeStamp', { value: 100 })
            window.dispatchEvent(old)
            vi.advanceTimersByTime(0)
            expect(snapshots).toHaveLength(1)
            expect(selectionTriggerAnchor(snapshots[0]!).left).toBe(42.25)
            expect(clears).toBe(0)
            const next = new Event(type)
            Object.defineProperty(next, 'timeStamp', { value: 300 })
            window.dispatchEvent(next)
            expect(clears).toBe(1)
        })
    }

    describe.each(['scroll', 'resize'])('a %s around a keyboard selection', (type) => {
        const key = (name: 'keydown' | 'keyup', init: KeyboardEventInit): void => { document.body.dispatchEvent(new KeyboardEvent(name, { bubbles: true, ...init })) }
        const viewportChange = (timeStamp: number): void => {
            const event = new Event(type)
            Object.defineProperty(event, 'timeStamp', { value: timeStamp })
            window.dispatchEvent(event)
        }
        beforeEach(() => {
            vi.advanceTimersByTime(1000)
            // The selection scrolls the field while its keys are still down, and releasing them takes several events.
            key('keydown', { key: 'End', shiftKey: true, ctrlKey: true }); key('keyup', { key: 'End', shiftKey: true, ctrlKey: true })
            key('keyup', { key: 'Shift', ctrlKey: true }); key('keyup', { key: 'Control' })
            vi.advanceTimersByTime(150)
            expect(snapshots).toHaveLength(1)
        })

        it('keeps the selection when the event is older and only arrives late', () => {
            viewportChange(performance.now() - 151)
            viewportChange(performance.now() - 1)
            expect(clears).toBe(0)
        })

        it('clears the selection when the page moves afterwards', () => {
            viewportChange(performance.now() + 1)
            expect(clears).toBe(1)
        })

        it('does not exempt an older event once another key is pressed', () => {
            key('keydown', { key: 'PageDown' })
            viewportChange(performance.now() - 151)
            expect(clears).toBe(1)
        })
    })

    it('does not let a previous release exempt a later press from viewport cancellation', () => {
        pointerUp(document.body, { x: 42, y: 30, timeStamp: 200 }); vi.advanceTimersByTime(0)
        press()
        const old = new Event('scroll')
        Object.defineProperty(old, 'timeStamp', { value: 100 })
        window.dispatchEvent(old)
        expect(clears).toBe(1)
    })

    it('lets a new press cancel the old release and its keyboard deadline', () => {
        release()
        press()
        vi.advanceTimersByTime(0)
        expect(snapshots).toHaveLength(0)
        document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
        press(); release()
        vi.advanceTimersByTime(150)
        expect(snapshots).toHaveLength(1)
        expect(selectionTriggerAnchor(snapshots[0]!).width).toBe(1)
    })

    it('does not lend a collapsed release to a later selection that happens to have the same endpoints', () => {
        release()
        const previous = current
        current = Object.assign(pageSelection(''), { isCollapsed: true })
        document.dispatchEvent(new Event('selectionchange'))
        current = previous
        vi.advanceTimersByTime(0)
        expect(snapshots).toHaveLength(0)
    })
})

/**
 * Gesture facts for translate on selection: whether the press-to-release gesture changed the selection,
 * whether it was a double click, whether the selection is editable, and that the card's own keyboard and
 * pointer events never count.
 */
describe('startSelectionDetector gestures', () => {
    let current: Selection
    let gestures: SelectionGesture[]
    let presses: boolean[]

    function endpoints(text: string, node: Node, start: number, end: number): Selection {
        return Object.assign(pageSelection(text), { anchorNode: node, focusNode: node, anchorOffset: start, focusOffset: end })
    }
    const collapsed = (node: Node): Selection => Object.assign(pageSelection(''), { isCollapsed: true, anchorNode: node, focusNode: node, anchorOffset: 0, focusOffset: 0 })

    function press(target: EventTarget, init: { detail?: number; button?: number; ctrlKey?: boolean; pointerId?: number } = {}): void {
        const down = new MouseEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, button: init.button ?? 0, ctrlKey: init.ctrlKey ?? false })
        Object.defineProperty(down, 'isPrimary', { value: true })
        Object.defineProperty(down, 'pointerType', { value: 'mouse' })
        if (init.pointerId !== undefined) Object.defineProperty(down, 'pointerId', { value: init.pointerId })
        target.dispatchEvent(down)
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: init.button ?? 0, detail: init.detail ?? 1 }))
    }

    beforeEach(() => {
        stop?.()
        gestures = []
        presses = []
        const para = document.getElementById('para')!
        current = collapsed(para)
        stop = startSelectionDetector({
            ownHostTagNames: OWN_HOSTS,
            onSelection: (snapshot, gesture) => { selections.push(snapshot.text); gestures.push(gesture) },
            onClear: () => { clears += 1 },
            onPress: (primary) => { presses.push(primary) },
            getSelection: () => current,
        })
    })

    it('reports a drag that made a new selection as a changed pointer gesture', () => {
        const para = document.getElementById('para')!
        press(para)
        current = endpoints('quick brown', para, 4, 15)
        pointerUp(para)
        vi.runAllTimers()
        expect(selections).toEqual(['quick brown'])
        expect(gestures).toEqual([{ source: 'pointer', changed: true, doubleClick: false, editable: false }])
        expect(presses).toEqual([true])
    })

    it('accepts only a changed, stable page selection released by the same primary pointer over the card', () => {
        const para = document.getElementById('para')!, card = shadowButton('card')
        const dispatch = (target: EventTarget, type: string, pointerId = 1, isPrimary = true) => {
            const event = new MouseEvent(type, { bubbles: true, composed: true, button: 0 })
            Object.defineProperties(event, { pointerType: { value: 'mouse' }, pointerId: { value: pointerId }, isPrimary: { value: isPrimary } })
            target.dispatchEvent(event)
        }
        const drag = () => {
            current = collapsed(para)
            dispatch(para, 'pointerdown')
            current = endpoints('quick', para, 4, 9)
        }
        drag()
        dispatch(card, 'pointercancel')
        dispatch(card, 'pointerup')
        vi.runAllTimers()
        drag()
        dispatch(para, 'pointercancel')
        dispatch(para, 'pointerup')
        vi.runAllTimers()
        dispatch(card, 'pointerdown')
        dispatch(para, 'pointerup')
        vi.runAllTimers()
        drag()
        dispatch(card, 'pointerup', 2)
        vi.runAllTimers()
        drag()
        dispatch(card, 'pointerup', 1, false)
        vi.runAllTimers()
        drag()
        dispatch(card, 'pointerdown')
        dispatch(card, 'pointerup')
        vi.runAllTimers()
        dispatch(para, 'pointerdown')
        dispatch(card, 'pointerup')
        vi.runAllTimers()
        drag()
        dispatch(card, 'pointerup')
        current = endpoints('brown', para, 10, 15)
        vi.runAllTimers()
        expect(selections).toEqual([])
        drag()
        dispatch(card, 'pointerup')
        expect(selections).toEqual([])
        vi.advanceTimersByTime(0)
        expect(selections).toEqual(['quick'])
        expect(gestures).toEqual([{ source: 'pointer', changed: true, doubleClick: false, editable: false }])
    })

    it('reports a click that left the selection as it was, and a release without a press, as unchanged', () => {
        const para = document.getElementById('para')!
        current = endpoints('quick brown', para, 4, 15)
        press(para)
        current = endpoints('quick brown', para, 4, 15)
        pointerUp(para)
        vi.runAllTimers()
        pointerUp(para)
        vi.runAllTimers()
        expect(gestures.map((gesture) => gesture.changed)).toEqual([false, false])
    })

    it('marks the release that ends a double click, and only that one', () => {
        const para = document.getElementById('para')!
        press(para, { detail: 2 })
        current = endpoints('quick', para, 4, 9)
        pointerUp(para)
        vi.runAllTimers()
        // The third click of a triple click selects the paragraph and is an ordinary changed selection.
        press(para, { detail: 3 })
        current = endpoints('The quick brown fox', para, 0, 19)
        pointerUp(para)
        vi.runAllTimers()
        expect(gestures).toEqual([
            { source: 'pointer', changed: true, doubleClick: true, editable: false },
            { source: 'pointer', changed: true, doubleClick: false, editable: false },
        ])
    })

    it('marks selections in editable regions and reports keyboard selections as such', () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="editor" contenteditable="true"><p id="line">Draft text</p></div>')
        const line = document.getElementById('line')!
        press(line)
        current = endpoints('Draft', line.firstChild!, 0, 5)
        pointerUp(line)
        vi.runAllTimers()
        document.getElementById('para')!.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true, composed: true }))
        vi.runAllTimers()
        // Ctrl+A, also with Caps Lock on.
        for (const key of ['a', 'A']) document.body.dispatchEvent(new KeyboardEvent('keyup', { key, ctrlKey: true, bubbles: true, composed: true }))
        vi.runAllTimers()
        document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'A', ctrlKey: true, bubbles: true, composed: true }))
        vi.runAllTimers()
        expect(gestures).toEqual([
            { source: 'pointer', changed: true, doubleClick: false, editable: true },
            { source: 'keyboard', changed: true, doubleClick: false, editable: true },
            { source: 'keyboard', changed: true, doubleClick: false, editable: true },
            { source: 'keyboard', changed: true, doubleClick: false, editable: true },
        ])
    })

    it('ignores presses and key releases from its own hosts, so arrow keys in the card never bring the trigger back', () => {
        current = endpoints('quick brown', document.getElementById('para')!, 4, 15)
        const inCard = shadowButton('card')
        press(inCard)
        expect(presses).toEqual([])
        for (const key of ['ArrowLeft', 'ArrowDown', 'Home', 'a']) inCard.dispatchEvent(new KeyboardEvent('keyup', { key, shiftKey: true, bubbles: true, composed: true }))
        vi.runAllTimers()
        expect(selections).toEqual([])
        // Secondary buttons still count as a press on the page (a pending automatic open gives way), but never select.
        press(document.getElementById('para')!, { button: 2 })
        expect(presses).toEqual([false])
    })

    it('takes a Control-click on macOS for the context menu, and for an ordinary press elsewhere', () => {
        const para = document.getElementById('para')!
        const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
        // Chrome selects the word below the pointer when the menu opens.
        press(para, { ctrlKey: true, pointerId: 1 })
        current = endpoints('quick', para, 4, 9)
        pointerUp(para, { pointerId: 1 })
        vi.runAllTimers()
        expect(presses).toEqual([false])
        expect(selections).toEqual([])
        userAgent.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
        current = collapsed(para)
        press(para, { ctrlKey: true, pointerId: 1 })
        current = endpoints('quick', para, 4, 9)
        pointerUp(para, { pointerId: 1 })
        vi.runAllTimers()
        userAgent.mockRestore()
        expect(presses).toEqual([false, true])
        expect(gestures).toEqual([{ source: 'pointer', changed: true, doubleClick: false, editable: false }])
    })
})

/** macOS never reports the release of a key pressed with Command; only modifiers are reported while it is held. */
describe('startSelectionDetector keys held with Command', () => {
    const key = (type: 'keydown' | 'keyup', name: string, init: KeyboardEventInit = {}, target: EventTarget = document.body): void => {
        target.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, composed: true, ...init }))
    }
    const selectAll = (): void => {
        key('keydown', 'Meta', { metaKey: true })
        key('keydown', 'a', { metaKey: true })
    }

    it('reports Cmd+A once Command is released, also after a copy in between', () => {
        selectAll()
        key('keydown', 'c', { metaKey: true })
        vi.runAllTimers()
        expect(selections).toEqual([])
        key('keyup', 'Meta')
        vi.advanceTimersByTime(149)
        expect(selections).toEqual([])
        vi.advanceTimersByTime(1)
        expect(selections).toEqual(['The quick brown fox'])
    })

    it.each([['Shift', 'Meta'], ['Meta', 'Shift']])('reports Cmd+Shift+Arrow once when %s goes up before %s', (first, second) => {
        key('keydown', 'Meta', { metaKey: true })
        key('keydown', 'Shift', { metaKey: true, shiftKey: true })
        key('keydown', 'ArrowRight', { metaKey: true, shiftKey: true })
        key('keyup', first, first === 'Shift' ? { metaKey: true } : { shiftKey: true })
        vi.runAllTimers()
        key('keyup', second)
        vi.runAllTimers()
        expect(selections).toEqual(['The quick brown fox'])
    })

    it('knows select all by the key itself on a layout without Latin letters', () => {
        key('keydown', 'ф', { code: 'KeyA', metaKey: true })
        key('keyup', 'Meta')
        vi.runAllTimers()
        expect(selections).toEqual(['The quick brown fox'])
        key('keyup', 'ф', { code: 'KeyA', ctrlKey: true })
        vi.runAllTimers()
        expect(selections).toHaveLength(2)
        // AZERTY has Q in that place.
        key('keyup', 'q', { code: 'KeyA', ctrlKey: true })
        vi.runAllTimers()
        expect(selections).toHaveLength(2)
    })

    it('does not report a second time where the key itself reports its release', () => {
        selectAll()
        key('keyup', 'a', { metaKey: true })
        vi.runAllTimers()
        key('keyup', 'Meta')
        vi.runAllTimers()
        expect(selections).toEqual(['The quick brown fox'])
    })

    it('leaves Command alone, other shortcuts, keys in the card and a selection ended by a press unreported', () => {
        for (const name of ['c', 'ArrowLeft']) {
            key('keydown', 'Meta', { metaKey: true })
            key('keydown', name, { metaKey: true })
            key('keyup', 'Meta')
        }
        const inCard = shadowButton('card')
        key('keydown', 'a', { metaKey: true }, inCard)
        key('keyup', 'Meta')
        selectAll()
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }))
        key('keyup', 'Meta')
        vi.runAllTimers()
        expect(selections).toEqual([])
    })

    it('drops the selection when the page was left with Command held', () => {
        stop?.()
        let owned = true
        stop = startSelectionDetector({
            ownHostTagNames: OWN_HOSTS,
            onSelection: (snapshot) => selections.push(snapshot.text),
            onClear: () => { clears += 1 },
            getSelection: () => pageSelection('The quick brown fox'),
            captureGestureOwner: () => { const captured = owned; return () => captured && owned },
        })
        selectAll()
        // Cmd+Tab: Command goes up in another app, or on the way back.
        owned = false
        key('keyup', 'Meta')
        vi.runAllTimers()
        expect(selections).toEqual([])
    })
})
