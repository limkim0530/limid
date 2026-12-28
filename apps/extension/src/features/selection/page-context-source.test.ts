import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureControlSelection, captureSelection, capturedControlSelection, type SelectionSnapshot } from './selection-snapshot'
import { createPageContextSource } from './page-context-source'
import type { PageContextPreparation, PageContextSource } from './page-context-api'

const ownHostTagNames = ['limid-trigger', 'limid-quick-ui']
const rect = new DOMRect(1, 1, 20, 20)
let sources: PageContextSource[]
beforeEach(() => { sources = [] })
afterEach(() => { sources.forEach(source => source.revoke()); document.getSelection()?.removeAllRanges(); document.body.replaceChildren(); vi.restoreAllMocks() })

function snapshot(start: Node, startOffset: number, end = start, endOffset = startOffset + 4): SelectionSnapshot {
    const range = document.createRange(); range.setStart(start, startOffset); range.setEnd(end, endOffset)
    Object.assign(range, { getClientRects: () => [rect] })
    const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    return captureSelection(selection, { ownHostTagNames })!
}
function source(value: SelectionSnapshot, isAllowed = () => true): PageContextSource {
    const result = createPageContextSource(value, { ownHostTagNames, isAllowed })!
    expect(result).toBeDefined(); sources.push(result); return result
}
function paragraph(text = 'The bank and bank.') {
    const element = document.createElement('p'); element.textContent = text; document.body.append(element)
    return { element, text: element.firstChild as Text }
}
function ready(result: ReturnType<PageContextSource['prepare']>): PageContextPreparation {
    expect(typeof result).toBe('object'); return result as PageContextPreparation
}
function control(value = 'The bank and bank.', readonly = false) {
    const element = document.createElement('textarea'); element.value = value; element.readOnly = readonly
    document.body.append(element); vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(rect)
    element.setSelectionRange(value.lastIndexOf('bank'), value.lastIndexOf('bank') + 4)
    return { element, snapshot: captureControlSelection(element, { ownHostTagNames })! }
}

describe('Kernel page source proof and complete bounded extraction', () => {
    it('captures only private endpoints, transfers proof once, rejects entry clones and creates no default observer or neighbor read', () => {
        const p = paragraph(), neighbor = document.createTextNode('neighbor marker'); p.element.append(neighbor)
        const read = vi.spyOn(neighbor, 'data', 'get'), observers = vi.spyOn(globalThis, 'MutationObserver')
        const original = snapshot(p.text, 13), s = source(original)
        expect(Object.keys(original).sort()).toEqual(['capturedAt', 'rect', 'text'])
        expect(read).not.toHaveBeenCalled(); expect(observers).not.toHaveBeenCalled()
        expect(createPageContextSource(original, { ownHostTagNames, isAllowed: () => true })).toBeUndefined()
        expect(createPageContextSource({ ...original }, { ownHostTagNames, isAllowed: () => true })).toBeUndefined()
        expect(ready(s.prepare()).contextualLookup).toEqual({ start: 13, end: 17 })
    })
    it('grants no proof to a synthetic Selection wrapper, even when its Range uses real DOM nodes', () => {
        const p = paragraph(); snapshot(p.text, 4)
        const selection = document.getSelection()!, synthetic = {
            isCollapsed: false, rangeCount: 1, anchorNode: p.text, focusNode: p.text,
            toString: () => 'bank', getRangeAt: () => selection.getRangeAt(0),
        } as unknown as Selection
        const captured = captureSelection(synthetic, { ownHostTagNames })!
        expect(captured.text).toBe('bank')
        expect(createPageContextSource(captured, { ownHostTagNames, isAllowed: () => true })).toBeUndefined()
    })
    it('does not read SVG or MathML text subtrees and maps the selected HTML term around separators', () => {
        const p = paragraph()
        let reads = 0
        for (const [namespace, tag] of [['http://www.w3.org/2000/svg', 'svg'], ['http://www.w3.org/1998/Math/MathML', 'math']]) {
            const element = document.createElementNS(namespace!, tag!), text = document.createTextNode('NAMESPACE_MARKER')
            element.append(text); p.element.append(element)
            vi.spyOn(text, 'data', 'get').mockImplementation(() => { reads += 1; throw new Error('Namespace subtree was read') })
        }
        p.element.append(document.createTextNode('tail'))
        const result = source(snapshot(p.text, 13)).prepare()
        expect(reads).toBe(0); expect(ready(result).text).toBe('The bank and bank.\n\ntail')
    })
    it('uses the actual second bank across inline elements and element child endpoints, without including href or hidden content', () => {
        const p = paragraph('The bank and '), em = document.createElement('em'), link = document.createElement('a')
        em.textContent = 'ba'; link.textContent = 'nk'; link.href = 'https://secret.invalid/HREF_MARKER'
        const ignored = document.createElement('span'); ignored.hidden = true; ignored.textContent = 'HIDDEN_MARKER'
        p.element.append(em, link, ignored, document.createTextNode('.'))
        const prepared = ready(source(snapshot(p.element, 1, p.element, 3)).prepare())
        expect(prepared.text).toBe('The bank and bank\n.'); expect(prepared.contextualLookup).toEqual({ start: 13, end: 17 })
        expect(prepared.confirm()).toEqual({ text: prepared.text, contextualLookup: prepared.contextualLookup })
    })
    it('emits br and skip separators without reading forbidden descendants or neighboring controls, parents and siblings', () => {
        const p = paragraph('The bank'), br = document.createElement('br'); p.element.append(br)
        for (const [tag, attribute] of [['span', 'aria-hidden'], ['span', 'inert'], ['span', 'data-limid-ignore'], ['script', ''], ['textarea', ''], ['limid-quick-ui', '']] as const) {
            const ignored = document.createElement(tag); if (attribute) ignored.setAttribute(attribute, attribute === 'aria-hidden' ? 'true' : '')
            if (ignored instanceof HTMLScriptElement) ignored.type = 'application/json'
            const text = document.createTextNode('FORBIDDEN'.repeat(2000)); ignored.append(text); p.element.append(ignored)
            vi.spyOn(text, 'data', 'get').mockImplementation(() => { throw new Error('Forbidden text was read') })
        }
        p.element.append(document.createTextNode('next paragraph-like line'))
        const sibling = paragraph('SIBLING_MARKER')
        vi.spyOn(sibling.text, 'data', 'get').mockImplementation(() => { throw new Error('Sibling text was read') })
        const prepared = ready(source(snapshot(p.text, 4)).prepare())
        expect(prepared.text).toBe('The bank\n' + '\n'.repeat(6) + 'next paragraph-like line')
        expect(prepared.contextualLookup).toEqual({ start: 4, end: 8 })
    })
    it('lets DOM context change before explicit view only while the fixed nodes and offsets still select the original term', () => {
        const p = paragraph(), s = source(snapshot(p.text, 13))
        p.text.appendData(' Latest context.')
        expect(ready(s.prepare()).text).toBe('The bank and bank. Latest context.')
        p.text.replaceData(13, 4, 'fund'); expect(s.prepare()).toBe('changed')
    })
    it('rejects a same-text replacement rather than finding another occurrence', () => {
        const p = paragraph(), s = source(snapshot(p.text, 13)); p.element.replaceChildren(document.createTextNode(p.text.data))
        expect(s.prepare()).toBe('changed')
    })
    it('rejects cross-block, nested-block, contenteditable, no-block and hidden ancestor selections', () => {
        const first = paragraph(), second = paragraph()
        expect(source(snapshot(first.text, 13, second.text, 4)).prepare()).toBe('unavailable')
        const s = source(snapshot(first.text, 13)); const nested = document.createElement('div'); nested.textContent = 'nested'; first.element.append(nested)
        expect(s.prepare()).toBe('unavailable'); nested.remove()
        first.element.setAttribute('contenteditable', 'true'); expect(s.prepare()).toBe('unavailable')
        first.element.removeAttribute('contenteditable'); first.element.style.visibility = 'hidden'; expect(s.prepare()).toBe('unavailable')
        const text = document.createTextNode('The bank is open.'); document.body.append(text)
        expect(source(snapshot(text, 4)).prepare()).toBe('unavailable')
    })
    it('enforces text reads before copying, visits at most 256 nodes, and refuses the complete 2001-point block', () => {
        for (const size of [8192, 8193]) {
            const p = paragraph(' '.repeat(size - 9) + 'bank tail'), s = source(snapshot(p.text, size - 9))
            const reads = vi.spyOn(p.text, 'data', 'get')
            if (size === 8192) expect(ready(s.prepare()).text).toBe('bank tail')
            else { expect(s.prepare()).toBe('too-large'); expect(reads).not.toHaveBeenCalled() }
            p.element.remove()
        }
        for (const count of [256, 257]) {
            const p = paragraph('bank ')
            for (let index = 2; index < count; index++) p.element.append(document.createTextNode('x'))
            const result = source(snapshot(p.text, 0)).prepare()
            expect(typeof result === 'string' ? result : result.text.length).toBe(count === 256 ? 259 : 'too-large')
            p.element.remove()
        }
        const p = paragraph('bank ' + 'x'.repeat(1996)); expect(source(snapshot(p.text, 0)).prepare()).toBe('too-large')
    })
    it('checks bounded composed ancestors and does not read through a ShadowRoot host', () => {
        for (const count of [28, 29]) {
            const p = paragraph(); let parent: Element = p.element
            p.element.replaceChildren()
            for (let index = 0; index < count; index++) { const span = document.createElement('span'); parent.append(span); parent = span }
            parent.append(p.text)
            const result = source(snapshot(p.text, 4)).prepare()
            expect(typeof result === 'string' ? result : result.text).toBe(count === 28 ? 'The bank and bank.' : 'too-large')
            p.element.remove()
        }
        const host = document.createElement('div'); host.textContent = 'HOST_MARKER'; document.body.append(host)
        const shadow = host.attachShadow({ mode: 'open' }), p = document.createElement('p'); p.textContent = 'The bank is open.'; shadow.append(p)
        // jsdom does not expose a native Shadow DOM Selection; real Chrome coverage owns that capability.
        expect(createPageContextSource({ text: 'bank', rect, capturedAt: 1 }, { ownHostTagNames, isAllowed: () => true })).toBeUndefined()
    })
    it('keeps current control associations for writeback and permits readonly context only from the same original value and range', () => {
        const c = control(undefined, true), original = capturedControlSelection(c.snapshot), s = source(c.snapshot)
        expect(capturedControlSelection(c.snapshot)).toBe(original)
        const prepared = ready(s.prepare()); expect(prepared.kind).toBe('control')
        expect(prepared.contextualLookup).toEqual({ start: 13, end: 17 })
        c.element.value = 'The bank and fund.'; expect(prepared.confirm()).toBe('changed')
        expect(s.prepare()).toBe('changed'); expect(capturedControlSelection(c.snapshot)).toBe(original)
    })
    it.each(['text', 'search', 'url', 'tel'])('supports %s input without scanning another field', type => {
        const field = document.createElement('input'); field.type = type; field.value = 'The bank and bank.'; document.body.append(field)
        vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(rect); field.setSelectionRange(13, 17)
        expect(ready(source(captureControlSelection(field, { ownHostTagNames })!).prepare()).text).toBe(field.value)
    })
})

describe('one-use preparation and synchronous mutation retirement', () => {
    it('consumes exactly once, and cancel, reprepare and old cleanup do not revive or cancel a new ticket', () => {
        const p = paragraph(), s = source(snapshot(p.text, 4)), a = ready(s.prepare()), b = ready(s.prepare())
        a.cancel(); expect(a.current()).toBe(false); expect(a.confirm()).toBe('changed'); expect(b.current()).toBe(true)
        expect(b.confirm()).toEqual({ text: 'The bank and bank.', contextualLookup: { start: 4, end: 8 } })
        expect(b.confirm()).toBe('changed')
        const c = ready(s.prepare()); c.cancel(); expect(c.confirm()).toBe('changed')
        const d = ready(s.prepare()); s.revoke(); expect(d.current()).toBe(false); expect(s.prepare()).toBe('changed')
    })
    it('takes undelivered records even when text or the entire original block was changed back in the same tick', () => {
        const p = paragraph(), s = source(snapshot(p.text, 4)), notify = vi.fn(), prepared = ready(s.prepare(notify))
        p.text.replaceData(0, 3, 'Our'); p.text.replaceData(0, 3, 'The')
        expect(prepared.current()).toBe(false); expect(notify).toHaveBeenCalledOnce(); expect(prepared.confirm()).toBe('changed')
        const next = ready(s.prepare()); p.element.remove(); document.body.append(p.element)
        expect(next.confirm()).toBe('changed')
    })
    it.each(['input', 'change', 'compositionstart'])('a control %s invalidates a preview even when value is unchanged', event => {
        const c = control(), prepared = ready(source(c.snapshot).prepare())
        c.element.dispatchEvent(new Event(event)); expect(prepared.confirm()).toBe('changed')
    })
    it('rechecks ancestor styles, current policy and value without events; failed confirm consumes the original ticket', () => {
        const p = paragraph(), s = source(snapshot(p.text, 4)), prepared = ready(s.prepare())
        document.body.style.display = 'none'; expect(prepared.confirm()).toBe('unavailable'); document.body.style.display = ''
        expect(prepared.confirm()).toBe('changed')
        let allowed = true
        const c = control(), controlSource = source(c.snapshot, () => allowed), original = ready(controlSource.prepare())
        allowed = false; expect(original.confirm()).toBe('changed')
        allowed = true; const next = ready(controlSource.prepare()); c.element.value += ' changed'; expect(next.confirm()).toBe('changed')
    })
    it('rejects a hidden document before reading and does not rely on a dispatched visibility event', () => {
        const p = paragraph(), s = source(snapshot(p.text, 4)), preparation = ready(s.prepare())
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        expect(preparation.confirm()).toBe('changed'); expect(s.prepare()).toBe('changed')
    })
})
