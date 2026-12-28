import { describe, expect, it } from 'vitest'
import { captureControlSelection, captureSelection, isEditableNode, isIgnoredNode, isPointerRect, normalizeSelectionText, pickAnchorRect, resolveActiveTextControl, selectionTriggerAnchor, type TextControl } from './selection-snapshot'

function rect(left: number, top: number, width: number, height: number): DOMRect {
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }
}

function rectList(rects: DOMRect[]): DOMRectList {
    const list = {
        length: rects.length,
        item: (i: number) => rects[i] ?? null,
        [Symbol.iterator]: function* () {
            yield* rects
        },
    } as unknown as DOMRectList
    rects.forEach((r, i) => Object.defineProperty(list, i, { value: r }))
    return list
}

describe('normalizeSelectionText', () => {
    it('normalises line endings and trims, keeping inner spaces', () => {
        expect(normalizeSelectionText('  a  b\r\nc\rd e \n')).toBe('a  b\nc\nd e')
    })
})

describe('pickAnchorRect', () => {
    it('prefers the last non-empty client rect', () => {
        const range = {
            getClientRects: () => rectList([rect(0, 0, 100, 10), rect(0, 12, 0, 0), rect(0, 24, 40, 10)]),
            getBoundingClientRect: () => rect(0, 0, 100, 34),
        }
        expect(pickAnchorRect(range)).toEqual({ left: 0, top: 24, right: 40, bottom: 34, width: 40, height: 10 })
    })

    it('falls back to the bounding rect and rejects empty geometry', () => {
        expect(pickAnchorRect({ getClientRects: () => rectList([]), getBoundingClientRect: () => rect(5, 5, 10, 10) })).toEqual({
            left: 5,
            top: 5,
            right: 15,
            bottom: 15,
            width: 10,
            height: 10,
        })
        expect(pickAnchorRect({ getClientRects: () => rectList([]), getBoundingClientRect: () => rect(0, 0, 0, 0) })).toBeUndefined()
    })
})

describe('isIgnoredNode', () => {
    it('ignores marked subtrees, own hosts and password inputs', () => {
        document.body.innerHTML = `
            <div id="plain"><span id="t">text</span></div>
            <div data-limid-ignore><span id="ignored">x</span></div>
            <limid-quick-ui><span id="own">x</span></limid-quick-ui>
            <input id="pw" type="password" />
        `
        expect(isIgnoredNode(document.getElementById('t'), ['limid-quick-ui'])).toBe(false)
        expect(isIgnoredNode(document.getElementById('ignored'), ['limid-quick-ui'])).toBe(true)
        expect(isIgnoredNode(document.getElementById('own'), ['limid-quick-ui'])).toBe(true)
        expect(isIgnoredNode(document.getElementById('pw'), [])).toBe(true)
    })

    it('walks out of shadow roots to the host', () => {
        document.body.innerHTML = '<limid-trigger id="host"></limid-trigger>'
        const host = document.getElementById('host')!
        const shadow = host.attachShadow({ mode: 'open' })
        const inner = document.createElement('span')
        shadow.append(inner)
        expect(isIgnoredNode(inner, ['limid-trigger'])).toBe(true)
    })
})

describe('isEditableNode', () => {
    it('finds the nearest explicit contenteditable state, through text nodes and open shadow roots', () => {
        document.body.innerHTML = '<p id="plain">text</p><div contenteditable="true"><p id="inside">edit <b id="bold">me</b></p><span contenteditable="false"><i id="island">fixed</i></span></div><div contenteditable=""><span id="empty">x</span></div><div contenteditable="plaintext-only"><span id="plaintext">x</span></div><div contenteditable="bogus"><span id="bogus">x</span></div><div id="host" contenteditable="true"></div>'
        const shadow = document.getElementById('host')!.attachShadow({ mode: 'open' })
        const shadowText = document.createTextNode('shadow')
        shadow.append(shadowText)
        expect(isEditableNode(document.getElementById('plain')!.firstChild)).toBe(false)
        expect(isEditableNode(document.getElementById('bold')!.firstChild)).toBe(true)
        expect(isEditableNode(document.getElementById('inside'))).toBe(true)
        expect(isEditableNode(document.getElementById('island')!.firstChild)).toBe(false)
        expect(isEditableNode(document.getElementById('empty'))).toBe(true)
        expect(isEditableNode(document.getElementById('plaintext'))).toBe(true)
        // An invalid value inherits, and there is nothing editable above it.
        expect(isEditableNode(document.getElementById('bogus'))).toBe(false)
        // Conservative inside an editable host: the trigger shows instead of an automatic request.
        expect(isEditableNode(shadowText)).toBe(true)
        expect(isEditableNode(null)).toBe(false)
    })

    it('treats a designMode document as editable throughout', () => {
        document.body.innerHTML = '<p id="plain">text</p>'
        document.designMode = 'on'
        try {
            expect(isEditableNode(document.getElementById('plain')!.firstChild)).toBe(true)
        } finally {
            document.designMode = 'off'
        }
    })
})

describe('captureSelection', () => {
    function fakeSelection(text: string, options: { collapsed?: boolean; node?: Node | null; rects?: DOMRect[] } = {}): Selection {
        return {
            isCollapsed: options.collapsed ?? false,
            rangeCount: 1,
            toString: () => text,
            anchorNode: options.node ?? document.body,
            focusNode: options.node ?? document.body,
            getRangeAt: () => ({
                getClientRects: () => rectList(options.rects ?? [rect(10, 20, 100, 16)]),
                getBoundingClientRect: () => rect(10, 20, 100, 16),
            }),
        } as unknown as Selection
    }

    it('captures text and geometry', () => {
        const snapshot = captureSelection(fakeSelection('Hello\r\nworld '), { ownHostTagNames: [], now: () => 42 })
        expect(snapshot).toEqual({ text: 'Hello\nworld', rect: { left: 10, top: 20, right: 110, bottom: 36, width: 100, height: 16 }, capturedAt: 42 })
    })

    it('keeps multiline source geometry while only the original snapshot offers the release anchor', () => {
        const pointer = { x: 42.25, y: 30.5 }
        const snapshot = captureSelection(fakeSelection('first\nlast', { rects: [rect(10, 20, 200, 16), rect(10, 40, 60, 16)] }), { ownHostTagNames: [], pointer, now: () => 42 })!
        const source = { left: 10, top: 40, right: 70, bottom: 56, width: 60, height: 16 }
        expect(snapshot.rect).toEqual(source)
        expect(Object.keys(snapshot).sort()).toEqual(['capturedAt', 'rect', 'text'])
        expect(selectionTriggerAnchor(snapshot)).toEqual({ left: 42.25, top: 30.5, right: 43.25, bottom: 31.5, width: 1, height: 1 })
        pointer.x = 999
        expect(selectionTriggerAnchor(snapshot).left).toBe(42.25)
        expect(selectionTriggerAnchor({ ...snapshot })).toBe(snapshot.rect)
        expect(selectionTriggerAnchor(JSON.parse(JSON.stringify(snapshot)) as typeof snapshot)).toEqual(source)
        expect(selectionTriggerAnchor(captureSelection(fakeSelection('first\nlast'), { ownHostTagNames: [] })!)).toEqual({ left: 10, top: 20, right: 110, bottom: 36, width: 100, height: 16 })
    })

    it.each([{ x: NaN, y: 20 }, { x: 20, y: Infinity }, { x: -0.1, y: 20 }, { x: 20, y: -0.1 }, { x: 320.1, y: 20 }, { x: 20, y: 240.1 }])('falls back to source geometry for invalid release %j', pointer => {
        const snapshot = captureSelection(fakeSelection('Hello'), { ownHostTagNames: [], pointer, viewport: { width: 320, height: 240 } })!
        expect(selectionTriggerAnchor(snapshot)).toBe(snapshot.rect)
    })

    it('accepts finite fractional points on the viewport edges', () => {
        const snapshot = captureSelection(fakeSelection('Hello'), { ownHostTagNames: [], pointer: { x: 320.25, y: 240.5 }, viewport: { width: 320.25, height: 240.5 } })!
        expect(selectionTriggerAnchor(snapshot).left).toBe(320.25)
        expect(selectionTriggerAnchor(snapshot).top).toBe(240.5)
    })

    it('accepts an empty host boundary only for a matching page release and its own live range', () => {
        document.body.innerHTML = '<p>page</p><limid-quick-ui></limid-quick-ui>'
        const host = document.body.lastElementChild!, anchor = document.body.firstElementChild!
        const options = { ownHostTagNames: [host.localName] }
        const range = fakeSelection('page').getRangeAt(0)
        const selection = Object.assign(fakeSelection('page'), { anchorNode: anchor, focusNode: host, getRangeAt: () => range })
        expect(captureSelection(selection, options)).toBeUndefined()
        const previous = captureSelection(selection, { ...options, releaseHost: host })!
        expect(previous.text).toBe('page')
        expect(captureSelection(selection, { ...options, previous })?.text).toBe('page')
        expect(captureSelection(selection, { ...options, previous: { ...previous } })).toBeUndefined()
        const replaced = Object.assign(fakeSelection('page'), { anchorNode: anchor, focusNode: host })
        expect(captureSelection(replaced, { ...options, previous })).toBeUndefined()
        anchor.setAttribute('data-limid-ignore', '')
        expect(captureSelection(selection, { ...options, releaseHost: host })).toBeUndefined()
        anchor.removeAttribute('data-limid-ignore')
        host.textContent = 'private'
        expect(captureSelection(selection, { ...options, previous })).toBeUndefined()
    })

    it('rejects collapsed, blank and ignored selections', () => {
        expect(captureSelection(null, { ownHostTagNames: [] })).toBeUndefined()
        expect(captureSelection(fakeSelection('x', { collapsed: true }), { ownHostTagNames: [] })).toBeUndefined()
        expect(captureSelection(fakeSelection('   \n '), { ownHostTagNames: [] })).toBeUndefined()
        document.body.innerHTML = '<div data-limid-ignore id="i">x</div>'
        expect(captureSelection(fakeSelection('x', { node: document.getElementById('i') }), { ownHostTagNames: [] })).toBeUndefined()
    })
})

/** jsdom has no layout: give a control an explicit viewport box. */
function placeControl(control: HTMLElement, box: { left: number; top: number; width: number; height: number }): void {
    Object.defineProperty(control, 'getBoundingClientRect', { value: () => rect(box.left, box.top, box.width, box.height), configurable: true })
}

function mountControls(): { ta: HTMLTextAreaElement; text: HTMLInputElement; pw: HTMLInputElement; email: HTMLInputElement; ignored: HTMLTextAreaElement } {
    document.body.innerHTML = `
        <textarea id="ta">Some text in a textarea</textarea>
        <input id="text" type="text" value="Search the page">
        <input id="search" type="search" value="Search the page">
        <input id="url" type="url" value="https://example.com/path">
        <input id="tel" type="tel" value="+1 555 0100">
        <input id="pw" type="password" value="hunter2secret">
        <input id="email" type="email" value="user@example.com">
        <input id="number" type="number" value="12345">
        <div data-limid-ignore><textarea id="ignored">ignored text</textarea></div>
        <limid-quick-ui id="own"></limid-quick-ui>
    `
    return {
        ta: document.getElementById('ta') as HTMLTextAreaElement,
        text: document.getElementById('text') as HTMLInputElement,
        pw: document.getElementById('pw') as HTMLInputElement,
        email: document.getElementById('email') as HTMLInputElement,
        ignored: document.getElementById('ignored') as HTMLTextAreaElement,
    }
}

function focusAndSelect(control: TextControl, start: number, end: number): void {
    control.focus()
    control.setSelectionRange(start, end)
}

describe('resolveActiveTextControl', () => {
    it('finds a focused textarea or text-like input that owns a selection', () => {
        const { ta } = mountControls()
        focusAndSelect(ta, 5, 9)
        expect(resolveActiveTextControl(document.activeElement, [])).toBe(ta)
        for (const id of ['text', 'search', 'url', 'tel']) {
            const input = document.getElementById(id) as HTMLInputElement
            focusAndSelect(input, 0, 3)
            expect(resolveActiveTextControl(document.activeElement, []), id).toBe(input)
        }
    })

    it('never reads password fields and ignores types without a selection API', () => {
        const { pw, email } = mountControls()
        focusAndSelect(pw, 0, 7)
        expect(document.activeElement).toBe(pw)
        expect(resolveActiveTextControl(document.activeElement, [])).toBeUndefined()
        email.focus()
        expect(document.activeElement).toBe(email)
        expect(email.selectionStart).toBeNull()
        expect(resolveActiveTextControl(document.activeElement, [])).toBeUndefined()
        const number = document.getElementById('number') as HTMLInputElement
        number.focus()
        expect(resolveActiveTextControl(document.activeElement, [])).toBeUndefined()
    })

    it('requires a non-empty selection, focus, and a subtree the extension may read', () => {
        const { ta, ignored } = mountControls()
        focusAndSelect(ta, 4, 4)
        expect(resolveActiveTextControl(document.activeElement, [])).toBeUndefined()
        focusAndSelect(ta, 5, 9)
        // A control that lost focus keeps its range; it must not count (conclusion 3).
        ta.blur()
        expect(ta.selectionEnd).toBe(9)
        expect(document.activeElement).toBe(document.body)
        expect(resolveActiveTextControl(document.activeElement, [])).toBeUndefined()
        expect(resolveActiveTextControl(null, [])).toBeUndefined()
        expect(resolveActiveTextControl(document.getElementById('own'), ['limid-quick-ui'])).toBeUndefined()
        focusAndSelect(ignored, 0, 7)
        expect(resolveActiveTextControl(document.activeElement, [])).toBeUndefined()
    })

    it('descends open shadow roots to the focused control, and stops at our own hosts', () => {
        document.body.innerHTML = '<my-widget id="widget"></my-widget><limid-quick-ui id="card"></limid-quick-ui>'
        const widget = document.getElementById('widget')!
        const inner = document.createElement('textarea')
        inner.value = 'inside a shadow root'
        widget.attachShadow({ mode: 'open' }).append(inner)
        focusAndSelect(inner, 0, 6)
        expect(document.activeElement).toBe(widget)
        expect(resolveActiveTextControl(document.activeElement, ['limid-quick-ui'])).toBe(inner)

        const card = document.getElementById('card')!
        const own = document.createElement('input')
        own.type = 'text'
        own.value = 'card input'
        card.attachShadow({ mode: 'open' }).append(own)
        focusAndSelect(own, 0, 4)
        expect(document.activeElement).toBe(card)
        expect(resolveActiveTextControl(document.activeElement, ['limid-quick-ui'])).toBeUndefined()
    })
})

describe('captureControlSelection', () => {
    it('rejects an invalid control pointer and keeps the visible-control fallback', () => {
        const { ta } = mountControls()
        focusAndSelect(ta, 5, 9)
        placeControl(ta, { left: 40, top: 100, width: 300, height: 120 })
        const snapshot = captureControlSelection(ta, { ownHostTagNames: [], pointer: { x: NaN, y: 80 } })!
        expect(snapshot.rect).toEqual({ left: 40, top: 100, right: 340, bottom: 220, width: 300, height: 120 })
        expect(selectionTriggerAnchor(snapshot)).toBe(snapshot.rect)
    })
    it('takes the selected slice of the value, normalised, and anchors it to the pointer as a 1 × 1 rect', () => {
        const { ta } = mountControls()
        ta.value = '  first\r\nsecond  line \r\n'
        focusAndSelect(ta, 0, ta.value.length)
        const snapshot = captureControlSelection(ta, { ownHostTagNames: [], pointer: { x: 120, y: 80 }, now: () => 7 })
        expect(snapshot).toEqual({ text: 'first\nsecond  line', rect: { left: 120, top: 80, right: 121, bottom: 81, width: 1, height: 1 }, capturedAt: 7 })
        expect(isPointerRect(snapshot!.rect)).toBe(true)
        expect(isPointerRect({ left: 10, top: 20, right: 110, bottom: 36, width: 100, height: 16 })).toBe(false)
        // The control's API value already has LF line breaks; the slice is taken from that value.
        focusAndSelect(ta, 5, 9)
        expect(captureControlSelection(ta, { ownHostTagNames: [], pointer: { x: 1, y: 1 } })?.text).toBe('st\ns')
    })

    it('returns nothing for a blank slice or an empty range', () => {
        const { ta } = mountControls()
        ta.value = 'a   \n  b'
        focusAndSelect(ta, 1, 6)
        expect(captureControlSelection(ta, { ownHostTagNames: [], pointer: { x: 1, y: 1 } })).toBeUndefined()
        focusAndSelect(ta, 2, 2)
        expect(captureControlSelection(ta, { ownHostTagNames: [], pointer: { x: 1, y: 1 } })).toBeUndefined()
    })

    it('without a pointer, uses the control box clipped to the viewport and gives up when it is scrolled out', () => {
        const { ta } = mountControls()
        focusAndSelect(ta, 5, 9)
        placeControl(ta, { left: 40, top: 100, width: 300, height: 120 })
        expect(captureControlSelection(ta, { ownHostTagNames: [], viewport: { width: 800, height: 600 }, now: () => 1 })).toEqual({ text: 'text', rect: { left: 40, top: 100, right: 340, bottom: 220, width: 300, height: 120 }, capturedAt: 1 })
        // Taller than the viewport and partly above it: only the visible part anchors the trigger.
        placeControl(ta, { left: -20, top: -50, width: 900, height: 1000 })
        expect(captureControlSelection(ta, { ownHostTagNames: [], viewport: { width: 800, height: 600 } })?.rect).toEqual({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 })
        placeControl(ta, { left: 40, top: 700, width: 300, height: 120 })
        expect(captureControlSelection(ta, { ownHostTagNames: [], viewport: { width: 800, height: 600 } })).toBeUndefined()
        placeControl(ta, { left: 40, top: -200, width: 300, height: 120 })
        expect(captureControlSelection(ta, { ownHostTagNames: [], viewport: { width: 800, height: 600 } })).toBeUndefined()
        // Default viewport is the window's inner size (jsdom: 1024 × 768).
        placeControl(ta, { left: 1000, top: 700, width: 300, height: 120 })
        expect(captureControlSelection(ta, { ownHostTagNames: [] })?.rect).toEqual({ left: 1000, top: 700, right: 1024, bottom: 768, width: 24, height: 68 })
    })
})

describe('captureSelection with text controls', () => {
    /** What Chrome reports while a text control owns the selection: collapsed, yet `toString()` echoes the control's text. */
    function controlPageSelection(text: string): Selection {
        return {
            isCollapsed: true,
            rangeCount: 1,
            toString: () => text,
            anchorNode: document.body,
            focusNode: document.body,
            getRangeAt: () => ({ getClientRects: () => rectList([]), getBoundingClientRect: () => rect(0, 0, 0, 0) }),
        } as unknown as Selection
    }

    it('prefers the focused control over the (collapsed) page selection when the switch is on', () => {
        const { ta } = mountControls()
        focusAndSelect(ta, 5, 9)
        const options = { ownHostTagNames: [], inputControls: true, activeElement: document.activeElement, now: () => 3 }
        expect(captureSelection(controlPageSelection('text'), { ...options, pointer: { x: 50, y: 60 } })).toEqual({ text: 'text', rect: { left: 50, top: 60, right: 51, bottom: 61, width: 1, height: 1 }, capturedAt: 3 })
        placeControl(ta, { left: 10, top: 20, width: 200, height: 40 })
        expect(captureSelection(controlPageSelection('text'), options)?.rect).toEqual({ left: 10, top: 20, right: 210, bottom: 60, width: 200, height: 40 })
    })

    it('ignores the control when the switch is off, or when nothing focused qualifies, and then follows the page rules', () => {
        const { ta, pw } = mountControls()
        focusAndSelect(ta, 5, 9)
        expect(captureSelection(controlPageSelection('text'), { ownHostTagNames: [], inputControls: false, activeElement: document.activeElement, pointer: { x: 1, y: 1 } })).toBeUndefined()
        expect(captureSelection(controlPageSelection('text'), { ownHostTagNames: [], activeElement: document.activeElement, pointer: { x: 1, y: 1 } })).toBeUndefined()
        expect(captureSelection(controlPageSelection('text'), { ownHostTagNames: [], inputControls: true, activeElement: null, pointer: { x: 1, y: 1 } })).toBeUndefined()
        focusAndSelect(pw, 0, 7)
        expect(captureSelection(controlPageSelection('•••••••'), { ownHostTagNames: [], inputControls: true, activeElement: document.activeElement, pointer: { x: 1, y: 1 } })).toBeUndefined()
        // A real page selection still captures as before, whatever the switch says.
        ta.blur()
        const page = { isCollapsed: false, rangeCount: 1, toString: () => 'Hello', anchorNode: document.body, focusNode: document.body, getRangeAt: () => ({ getClientRects: () => rectList([rect(10, 20, 100, 16)]), getBoundingClientRect: () => rect(10, 20, 100, 16) }) } as unknown as Selection
        expect(captureSelection(page, { ownHostTagNames: [], inputControls: true, activeElement: document.activeElement, pointer: { x: 1, y: 1 }, now: () => 5 })).toEqual({ text: 'Hello', rect: { left: 10, top: 20, right: 110, bottom: 36, width: 100, height: 16 }, capturedAt: 5 })
    })
})
