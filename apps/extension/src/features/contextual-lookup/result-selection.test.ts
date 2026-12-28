import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_TRANSLATION_TEXT_CODE_POINTS } from '@limid/contracts'
import { nativeResultSelection, readResultSelection, RESULT_SELECTION_LIMIT, sameResultRange } from './result-selection'

let root: HTMLDivElement
function node(tag: string, ...children: (string | Node)[]): HTMLElement {
    const element = document.createElement(tag)
    element.append(...children)
    return element
}
function marked(tag: string, ...children: (string | Node)[]): HTMLElement {
    const element = node(tag, ...children); element.dataset.aiResultText = ''; return element
}
function select(start: Node, from: number, end = start, to = start.textContent?.length ?? 0, backwards = false): Selection {
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.setBaseAndExtent(backwards ? end : start, backwards ? to : from, backwards ? start : end, backwards ? from : to)
    return selection
}
function text(): string | undefined {
    const value = readResultSelection(root)
    return value && 'text' in value ? value.text : undefined
}
beforeEach(() => { root = document.createElement('div'); document.body.append(root) })
afterEach(() => { document.getSelection()?.removeAllRanges(); document.body.replaceChildren() })

describe('bounded visible result selection', () => {
    it.each([false, true])('keeps exact inline text and native range for backwards=%s, without hover markers', backwards => {
        const a = marked('p', 'A ', node('strong', 'careful'), ' and ', node('em', 'complete'), ' sentence.')
        root.append(a)
        const selection = select(a.firstChild!, 2, a.lastChild!, 10, backwards)
        expect(text()).toBe('careful and complete sentence.')
        const value = readResultSelection(root)!
        expect(value && 'range' in value && sameResultRange(value.range, selection.getRangeAt(0))).toBe(true)
        expect(nativeResultSelection(root)).toBe(selection)
    })
    it('expresses paragraphs, lists and table cells without joining adjacent words', () => {
        const p = marked('p', 'First line', node('br'), 'Second line')
        const list = marked('ul', node('li', 'One'), node('li', node('strong', 'Two'), ' words'))
        const table = marked('table', node('tbody', node('tr', node('td', 'left'), node('td', 'right')), node('tr', node('td', 'below'), node('td', 'last'))))
        root.append(p, list, table)
        select(p.firstChild!, 0, table.querySelectorAll('td')[3]!.firstChild!, 4)
        expect(text()).toBe('First line\nSecond line\nOne\nTwo words\nleft\tright\nbelow\tlast')
    })
    it('excludes controls, hidden nodes, generated dictionary headings and link destinations', () => {
        const hidden = marked('span', 'private'); hidden.hidden = true
        const styled = marked('span', 'invisible'); styled.style.display = 'none'
        const aria = marked('span', 'hidden aria'); aria.setAttribute('aria-hidden', 'true')
        const link = node('a', 'visible label'); link.setAttribute('href', 'https://secret.example/path')
        const first = marked('p', 'Start ', document.createComment('internal marker'), node('button', 'Read aloud'), hidden, styled, aria, link, ' end')
        const heading = node('h3', 'Examples')
        const dictionary = node('section', heading, node('p', marked('span', 'Actual example.')))
        root.append(first, dictionary)
        select(first.firstChild!, 0, dictionary.lastChild!.firstChild!.firstChild!, 15)
        expect(text()).toBe('Start visible label end\nActual example.')
    })
    it('reads selected visible code and raw mathematics, rejects enhanced mathematics as a whole', () => {
        const code = marked('pre', node('code', node('span', 'const '), node('span', 'value'), ' = 1;'))
        const formula = marked('p', 'Before ', node('span', '$x+1$'), ' after')
        root.append(code, formula)
        select(code.firstChild!.firstChild!.firstChild!, 0, formula.lastChild!, 6)
        expect(text()).toBe('const value = 1;\nBefore $x+1$ after')
        const math = formula.children[0]! as HTMLElement; math.dataset.enhanced = 'math'
        expect(readResultSelection(root)).toEqual({ failure: 'math' })
        math.hidden = true
        expect(text()).toBe('const value = 1;\nBefore  after')
    })
    it('keeps internal whitespace, newlines and complete phrases over the old 100-character limit', () => {
        const source = '  a  b\n\tc ' + 'long sentence '.repeat(12) + '\n'
        root.append(marked('div', source)); select(root.firstChild!.firstChild!, 0)
        expect(text()).toBe(source.trim()); expect(text()!.length).toBeGreaterThan(100)
    })
    it('distinguishes repeated text by the native nodes rather than searching the raw result', () => {
        const first = marked('p', 'same'), last = marked('p', 'same'); root.append(first, last)
        select(first.firstChild!, 0); const a = readResultSelection(root)!
        select(last.firstChild!, 0); const b = readResultSelection(root)!
        expect(a && 'key' in a && b && 'key' in b && a.key !== b.key).toBe(true)
        expect(a && 'range' in a && b && 'range' in b && sameResultRange(a.range, b.range)).toBe(false)
    })
    it.each(['outside-start', 'outside-end', 'empty', 'unmarked'] as const)('never clips or invents a %s selection', kind => {
        const p = kind === 'unmarked' ? node('p', 'Result') : marked('p', 'Result'), outside = node('p', 'Outside')
        document.body.prepend(outside); root.append(p)
        if (kind === 'outside-start') select(outside.firstChild!, 0, p.firstChild!, 3)
        else if (kind === 'outside-end') select(p.firstChild!, 0, outside.firstChild!, 3)
        else select(p.firstChild!, 0, p.firstChild!, kind === 'empty' ? 0 : 6)
        expect(readResultSelection(root)).toBeUndefined()
    })
    it('rejects a selection spanning separate result bodies and more than one range', () => {
        const other = marked('div', 'Other'); document.body.append(other)
        root.append(marked('div', 'Result')); select(root.firstChild!.firstChild!, 0, other.firstChild!, 3)
        expect(readResultSelection(root)).toBeUndefined()
        expect(readResultSelection(root, { rangeCount: 2, isCollapsed: false } as Selection)).toBeUndefined()
    })
    it('accepts exactly 20,000 Unicode code points /40,000 UTF-16 units and rejects 20,001', () => {
        expect(RESULT_SELECTION_LIMIT).toBe(MAX_TRANSLATION_TEXT_CODE_POINTS)
        root.append(marked('div', '😀'.repeat(20_000))); select(root.firstChild!.firstChild!, 0)
        expect(text()).toHaveLength(40_000)
        root.firstChild!.textContent = '😀'.repeat(20_001); select(root.firstChild!.firstChild!, 0)
        expect(readResultSelection(root)).toEqual({ failure: 'limit' })
    })
    it.each([[0, 1], [1, 2], [0, 3]])('rejects split surrogate endpoints %j', (start, end) => {
        root.append(marked('div', '😀😀')); select(root.firstChild!.firstChild!, start, root.firstChild!.firstChild!, end)
        expect(readResultSelection(root)).toEqual({ failure: 'unicode' })
    })
    it('stops the DOM scan before accepting a partial result', () => {
        const p = marked('div', 'Start'); root.append(p)
        for (let index = 0; index < 20_000; index++) p.append(document.createTextNode(''))
        select(p.firstChild!, 0, p.firstChild!, 5)
        expect(readResultSelection(root)).toEqual({ failure: 'scan' })
    })
    it('stops collection at the result bound without returning a truncated selection', () => {
        root.append(marked('div', 'a'.repeat(400_001))); select(root.firstChild!.firstChild!, 0)
        expect(readResultSelection(root)).toEqual({ failure: 'scan' })
    })
})
