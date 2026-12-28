import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collectRuns, createTextWalker, isIgnored, marksInRun, MAX_RUN_LENGTH, textBlock } from './page-text'

class FakeStaticRange {
    startContainer: Node; startOffset: number; endContainer: Node; endOffset: number
    constructor(init: StaticRangeInit) { ({ startContainer: this.startContainer, startOffset: this.startOffset, endContainer: this.endContainer, endOffset: this.endOffset } = init) }
}
const body = (html: string): Element => {
    document.body.innerHTML = html
    return document.body.firstElementChild!
}
const texts = (element: Element): string[] => collectRuns(element).map(({ text }) => text)
/** What a range covers, read the way a reader sees it. */
const covered = ({ range }: { range: StaticRange }): string => {
    const live = document.createRange()
    live.setStart(range.startContainer, range.startOffset)
    live.setEnd(range.endContainer, range.endOffset)
    return live.toString()
}
beforeEach(() => { vi.stubGlobal('StaticRange', FakeStaticRange) })
afterEach(() => {
    document.body.innerHTML = ''
    document.documentElement.removeAttribute('lang')
    vi.unstubAllGlobals()
})

describe('collectRuns', () => {
    it('joins inline elements and separates blocks, line breaks and inline blocks', () => {
        expect(texts(body('<p>take <b>care</b> <a href="#">of <i>it</i></a></p>'))).toEqual(['take care of it'])
        expect(texts(body('<div>one<br>two<p>inner</p>three<span style="display:inline-block">four</span>five</div>'))).toEqual(['one', 'two', 'three', 'five'])
        expect(texts(body('<p>a<span style="display:contents">b</span><!-- c -->d</p>'))).toEqual(['abd'])
    })
    it('leaves out code, controls, editable content and icons, and does not join the text around it', () => {
        const ignored = ['<code>x</code>', '<button>x</button>', '<kbd>x</kbd>', '<svg><text>x</text></svg>', '<span contenteditable="true">x</span>', '<span contenteditable>x</span>', '<span role="code">x</span>', '<span role="presentation" aria-hidden="true">x</span>', '<i class="google-material-icons" aria-hidden="true">x</i>', '<i class="material-symbols-outlined">x</i>', '<span data-limid-ignore>x</span>', '<textarea>x</textarea>', '<style>x</style>']
        for (const html of ignored) {
            expect(texts(body(`<p>before ${html} after</p>`)), html).toEqual(['before ', ' after'])
            expect(isIgnored(document.querySelector('p')!.children[0]!.firstChild!), html).toBe(true)
        }
        expect(texts(body('<p>a <span contenteditable="false">b</span> <span role="presentation">c</span></p>'))).toEqual(['a b c'])
    })
    it('reads visible text that only screen readers skip', () => {
        const banner = body('<div><span aria-hidden="true"><span>The GitHub Copilot app</span> <span>New</span></span></div>')
        expect(texts(banner)).toEqual(['The GitHub Copilot app New'])
        expect(isIgnored(banner.querySelector('span span')!.firstChild!)).toBe(false)
    })
    it('reads ruby text without its notes', () => {
        expect(texts(body('<p><ruby>経<rp>(</rp><rt>けい</rt><rp>)</rp>済<rt>ざい</rt></ruby>の本</p>'))).toEqual(['経済の本'])
    })
    it('uses declared languages below the page level and separates them', () => {
        document.documentElement.lang = 'en'
        const runs = collectRuns(body('<section lang="fr"><p>le <b>mot</b> <span lang="de">Gift</span> ici</p></section>').firstElementChild!)
        expect(runs.map(({ text, language }) => [text, language])).toEqual([['le mot ', 'fr'], ['Gift', 'de'], [' ici', 'fr']])
        expect(collectRuns(body('<p>plain</p>'))[0]!.language).toBe('')
    })
    it('splits very long text between words', () => {
        const long = 'word '.repeat(MAX_RUN_LENGTH / 5 + 100), unbroken = 'x'.repeat(MAX_RUN_LENGTH + 1)
        const runs = collectRuns(body(`<p>${long}</p>`))
        expect(runs).toHaveLength(2)
        expect(runs.map(({ text }) => text).join('')).toBe(long)
        expect(runs.every(({ text }) => text.length <= MAX_RUN_LENGTH && !/^ord|^rd|^d/.test(text))).toBe(true)
        expect(texts(body(`<p>${unbroken}</p>`)).map((value) => value.length)).toEqual([MAX_RUN_LENGTH, 1])
        const [, second] = runs
        const at = second!.text.indexOf('word')
        expect(covered(marksInRun(second!, [at, at + 4])[0]!)).toBe('word')
    })
})

describe('marksInRun', () => {
    it('covers matches inside one text and across inline elements', () => {
        const [run] = collectRuns(body('<p>please <b>take</b> <i>care</i> of ice</p>'))
        const marks = marksInRun(run!, [7, 19, 20, 23])
        expect(run!.text.slice(7, 19)).toBe('take care of')
        expect(marks.map(covered)).toEqual(['take care of', 'ice'])
        expect(marks.map(({ nodes }) => nodes.length)).toEqual([4, 1])
        // A match that ends with a node does not reach into the next one.
        expect(marksInRun(run!, [7, 11])[0]!.nodes).toHaveLength(1)
    })
    it('skips text that changed after it was collected', () => {
        const element = body('<p>one <b>two</b> three</p>')
        const [run] = collectRuns(element)
        element.querySelector('b')!.firstChild!.nodeValue = 'changed'
        expect(marksInRun(run!, [0, 3, 4, 7, 8, 13]).map(covered)).toEqual(['one', 'three'])
    })
})

describe('finding text', () => {
    it('visits only text that can be marked', () => {
        const root = body('<main> <p>one</p><pre>no</pre><div role="presentation" aria-hidden="true"><p>no</p></div><p>two <code>no</code></p><script>no</script></main>')
        const walker = createTextWalker(root), found: string[] = []
        while (walker.nextNode()) found.push((walker.currentNode as Text).data)
        expect(found).toEqual(['one', 'two '])
    })
    it('takes the nearest element that is not inline as the block', () => {
        const root = body('<div><p>a <b><i>b</i></b></p></div>')
        expect(textBlock(root.querySelector('i')!.firstChild!)).toBe(root.querySelector('p'))
        document.body.innerHTML = 'text <span>in body</span>'
        expect(textBlock(document.querySelector('span')!.firstChild!)).toBe(document.body)
    })
})
