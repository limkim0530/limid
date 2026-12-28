import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ACCENT, HIGHLIGHT_NAME } from './highlight-style'
import type { MatchText } from './match-client'
import { mountVocabularyHighlight } from './mount-vocabulary-highlight'
import type { VocabularyHighlightHandle } from './vocabulary-highlight-api'

class FakeHighlight extends Set<StaticRange> { priority = 0 }
class FakeStaticRange {
    startContainer: Node; startOffset: number; endContainer: Node; endOffset: number
    constructor(init: StaticRangeInit) { ({ startContainer: this.startContainer, startOffset: this.startOffset, endContainer: this.endContainer, endOffset: this.endOffset } = init) }
}
class FakeSheet {
    text = ''
    replaceSync(text: string): void { this.text = text }
}
let viewport: { observed: Set<Element>; move(element: Element, isIntersecting: boolean): void; disconnected: boolean }
class FakeIntersectionObserver {
    constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
        viewport = { observed: new Set(), disconnected: false, move: (target, isIntersecting) => callback([{ target, isIntersecting }]) }
    }
    observe(element: Element): void {
        viewport.observed.add(element)
        // Like a browser, tell the first state later. Everything is near unless the test says otherwise.
        setTimeout(() => { if (!viewport.disconnected && element.isConnected && !element.closest('[data-far]')) viewport.move(element, true) }, 0)
    }
    disconnect(): void { viewport.disconnected = true }
}

const registry = new Map<string, FakeHighlight>()
const sheets = () => (document as unknown as { adoptedStyleSheets: FakeSheet[] }).adoptedStyleSheets
let hidden = false
let handle: VocabularyHighlightHandle | undefined
let words: string[]
let requests: MatchText[][]
/** Holds replies back when set. */
let gate: Promise<void> | undefined
const detectLanguage = vi.fn<(text: string) => Promise<{ isReliable: boolean; languages: { language: string; percentage: number }[] }>>()
const detected = (language: string, percentage = 99, isReliable = true) => ({ isReliable, languages: [{ language, percentage }] })

/** A tiny worker: whole listed words, the longest first. */
const worker = async (texts: readonly MatchText[]): Promise<number[][]> => {
    requests.push([...texts])
    const pattern = new RegExp(`\\b(?:${words.join('|')})\\b`, 'gi')
    const matches = texts.map(({ text }) => [...text.matchAll(pattern)].flatMap((hit) => [hit.index, hit.index + hit[0].length]))
    await gate
    return matches
}
const match = vi.fn(worker)
const marked = (): string[] => [...registry.get(HIGHLIGHT_NAME) ?? []].map(({ startContainer, startOffset, endContainer, endOffset }) => {
    const live = document.createRange()
    live.setStart(startContainer, startOffset)
    live.setEnd(endContainer, endOffset)
    return live.toString()
}).sort()
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(400) }
const start = async (html: string): Promise<void> => {
    document.body.innerHTML = html
    handle = mountVocabularyHighlight({ accentColor: null, match, detectLanguage })
    await settle()
}

beforeEach(() => {
    vi.useFakeTimers()
    registry.clear()
    words = ['device', 'ice cream', 'ice']
    requests = []
    gate = undefined
    hidden = false
    match.mockReset().mockImplementation(worker)
    detectLanguage.mockReset().mockResolvedValue(detected('en'))
    vi.stubGlobal('CSS', { highlights: registry })
    vi.stubGlobal('Highlight', FakeHighlight)
    vi.stubGlobal('StaticRange', FakeStaticRange)
    vi.stubGlobal('CSSStyleSheet', FakeSheet)
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => setTimeout(callback, 0))
    vi.stubGlobal('cancelIdleCallback', (id: number) => { clearTimeout(id) })
    Object.defineProperty(document, 'adoptedStyleSheets', { configurable: true, writable: true, value: [] })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
})
afterEach(() => {
    handle?.stop()
    handle = undefined
    document.body.innerHTML = ''
    document.documentElement.removeAttribute('lang')
    Reflect.deleteProperty(document, 'adoptedStyleSheets')
    Reflect.deleteProperty(document, 'hidden')
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe('mountVocabularyHighlight', () => {
    it('marks words without touching the page and removes everything on stop', async () => {
        const html = '<main><p>This device</p><p>and <b>that</b> device</p><pre>device</pre></main>'
        await start(html)
        expect(marked()).toEqual(['device', 'device'])
        expect(document.body.innerHTML).toBe(html)
        expect(registry.get(HIGHLIGHT_NAME)!.priority).toBe(-1)
        expect(sheets()).toHaveLength(1)
        expect(sheets()[0]!.text).toContain(DEFAULT_ACCENT)

        const own = new FakeSheet()
        sheets().push(own)
        const asked = requests.length
        handle!.stop()
        expect(registry.size).toBe(0)
        expect(sheets()).toEqual([own])
        expect(viewport.disconnected).toBe(true)
        document.querySelector('p')!.textContent = 'another device'
        await settle()
        expect(registry.size).toBe(0)
        expect(requests).toHaveLength(asked)
    })

    it('leaves a registry entry and style sheets alone that are not its own', async () => {
        await start('<p>device</p>')
        const foreign = new FakeHighlight()
        registry.set(HIGHLIGHT_NAME, foreign)
        handle!.stop()
        expect(registry.get(HIGHLIGHT_NAME)).toBe(foreign)
    })

    it('matches only near the viewport and keeps results for the way back', async () => {
        await start('<p id="near">device</p><p id="far" data-far>ice</p>')
        expect(requests.flat().map(({ text }) => text)).toEqual(['device'])
        expect(marked()).toEqual(['device'])

        const near = document.querySelector('#near')!, far = document.querySelector('#far')!
        viewport.move(near, false)
        viewport.move(far, true)
        await settle()
        expect(marked()).toEqual(['ice'])
        viewport.move(near, true)
        await settle()
        expect(marked()).toEqual(['device', 'ice'])
        expect(requests.flat()).toHaveLength(2)
    })

    it('changes the registry at most every 100 ms while blocks come and go', async () => {
        await start('<p>device</p><p>ice</p>')
        const paragraphs = [...document.querySelectorAll('p')], highlight = registry.get(HIGHLIGHT_NAME)!
        const add = vi.spyOn(highlight, 'add')
        for (let step = 0; step < 10; step += 1) {
            for (const element of paragraphs) viewport.move(element, step % 2 === 1)
            await vi.advanceTimersByTimeAsync(16)
        }
        await settle()
        expect(marked()).toEqual(['device', 'ice'])
        // Two marks per update; 160 ms allow at most three updates.
        expect(add.mock.calls.length).toBeLessThanOrEqual(6)
        expect(requests.flat()).toHaveLength(2)
    })

    it('follows added, edited and removed text and asks only for what changed', async () => {
        await start('<div><p id="a">device</p><p id="b">nothing</p></div>')
        requests = []
        const container = document.querySelector('div')!
        container.insertAdjacentHTML('beforeend', '<p>ice <i>cream</i></p>')
        document.querySelector('#b')!.firstChild!.nodeValue = 'a device now'
        await settle()
        expect(marked()).toEqual(['device', 'device', 'ice cream'])
        expect(requests.flat().map(({ text }) => text).sort()).toEqual(['a device now', 'ice cream'])

        // A browser reports a removed element as no longer visible.
        const removed = document.querySelector('#a')!
        removed.remove()
        viewport.move(removed, false)
        document.querySelector('i')!.textContent = 'cold'
        await settle()
        expect(marked()).toEqual(['device', 'ice'])
    })

    it('drops marks on edited text at once and keeps the others until the new answer', async () => {
        await start('<p>device <span>and</span> ice</p>')
        expect(marked()).toEqual(['device', 'ice'])
        let release!: () => void
        gate = new Promise((resolve) => { release = resolve })
        document.querySelector('p')!.firstChild!.nodeValue = 'my device '
        await Promise.resolve()
        expect(marked()).toEqual(['ice'])
        await settle()
        expect(requests).toHaveLength(2)
        expect(marked()).toEqual(['ice'])
        release()
        await settle()
        expect(marked()).toEqual(['device', 'ice'])
    })

    it('groups changes: at most one update in 200 ms', async () => {
        await start('<p>device</p>')
        const text = document.querySelector('p')!.firstChild!
        requests = []
        for (let step = 0; step < 10; step += 1) {
            text.nodeValue = `ice ${step}`
            await vi.advanceTimersByTimeAsync(20)
        }
        await settle()
        expect(requests.length).toBeLessThanOrEqual(2)
        expect(marked()).toEqual(['ice'])
    })

    it('drops an answer for text that changed or a page that stopped', async () => {
        let release!: () => void
        gate = new Promise((resolve) => { release = resolve })
        await start('<p>device</p>')
        document.querySelector('p')!.firstChild!.nodeValue = 'nothing left'
        await settle()
        release()
        await settle()
        expect(marked()).toEqual([])
        expect(requests.map(([first]) => first!.text)).toEqual(['device', 'nothing left'])

        gate = new Promise((resolve) => { release = resolve })
        document.querySelector('p')!.firstChild!.nodeValue = 'device'
        await settle()
        handle!.stop()
        release()
        await settle()
        expect(registry.size).toBe(0)
    })

    it('looks again on refresh and keeps the old marks until then', async () => {
        await start('<p id="near">device and ice</p><p id="far">device</p>')
        viewport.move(document.querySelector('#far')!, false)
        let release!: () => void
        gate = new Promise((resolve) => { release = resolve })
        words = ['ice']
        handle!.refresh({ accentColor: '#aa00ff' })
        expect(sheets()[0]!.text).toContain('#aa00ff')
        await settle()
        expect(marked()).toEqual(['device', 'ice'])
        release()
        await settle()
        expect(marked()).toEqual(['ice'])
        // A result from before the refresh is not used again.
        viewport.move(document.querySelector('#far')!, true)
        await settle()
        expect(marked()).toEqual(['ice'])
    })

    it('works in small steps and survives a page that replaces what is being read', async () => {
        let now = 0
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 5))
        const paragraph = (index: number): string => `<p>device ${index}</p>`
        document.body.innerHTML = Array.from({ length: 12 }, (_, index) => paragraph(index)).join('')
        handle = mountVocabularyHighlight({ accentColor: null, match, detectLanguage })
        await vi.advanceTimersByTimeAsync(1)
        expect(viewport.observed.size).toBeGreaterThan(0)
        expect(viewport.observed.size).toBeLessThan(12)
        const replaced = [...viewport.observed]
        document.body.innerHTML = Array.from({ length: 12 }, (_, index) => paragraph(index + 100)).join('')
        for (const element of replaced) viewport.move(element, false)
        await settle()
        clock.mockRestore()
        await settle()
        expect(marked().filter((text) => text === 'device')).toHaveLength(12)
    })

    it('waits in a hidden page and catches up when it is visible', async () => {
        hidden = true
        await start('<p>device</p>')
        expect(viewport.observed.size).toBe(0)
        expect(requests).toEqual([])
        hidden = false
        document.dispatchEvent(new Event('visibilitychange'))
        await settle()
        expect(marked()).toEqual(['device'])

        hidden = true
        document.querySelector('p')!.firstChild!.nodeValue = 'ice'
        await settle()
        expect(marked()).toEqual([])
        expect(requests).toHaveLength(1)
        hidden = false
        document.dispatchEvent(new Event('visibilitychange'))
        await settle()
        expect(marked()).toEqual(['ice'])
    })

    it('retries a failed request three times and then waits for the next change', async () => {
        match.mockRejectedValue(new Error('gone'))
        await start('<p>device</p>')
        await vi.advanceTimersByTimeAsync(60_000)
        expect(match).toHaveBeenCalledTimes(4)
        match.mockReset().mockImplementation(worker)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(match).not.toHaveBeenCalled()
        document.querySelector('p')!.append(' and ice')
        await settle()
        expect(marked()).toEqual(['device', 'ice'])
    })

    it('stops and starts when content becomes editable, but not when a dialog hides the page from screen readers', async () => {
        await start('<section contenteditable="true"><p>device</p></section><div><p>ice</p></div>')
        expect(marked()).toEqual(['ice'])
        document.querySelector('div')!.setAttribute('aria-hidden', 'true')
        await settle()
        expect(marked()).toEqual(['ice'])
        document.querySelector('section')!.removeAttribute('contenteditable')
        document.querySelector('div')!.setAttribute('contenteditable', 'true')
        await settle()
        expect(marked()).toEqual(['device'])
        document.querySelector('div')!.removeAttribute('contenteditable')
        await settle()
        expect(marked()).toEqual(['device', 'ice'])
    })

    it('puts its style sheet back when the page replaced the list', async () => {
        await start('<p>device</p>')
        ;(document as unknown as { adoptedStyleSheets: FakeSheet[] }).adoptedStyleSheets = []
        document.body.insertAdjacentHTML('beforeend', '<p>ice</p>')
        await settle()
        expect(sheets()).toHaveLength(1)
    })
})

describe('the language of the page', () => {
    const languages = (): string[] => requests.flat().map(({ language }) => language)
    const prose = 'A long enough sentence about a device that everybody can read.'

    it('trusts a reliable detection more than the page declaration', async () => {
        document.documentElement.lang = 'en'
        detectLanguage.mockResolvedValue(detected('de'))
        await start(`<nav><a>Menu</a></nav><p>${prose}</p>`)
        expect(new Set(languages())).toEqual(new Set(['de']))
        // Sentences come before labels in the sample.
        expect(detectLanguage.mock.calls[0]![0].startsWith(prose)).toBe(true)
    })
    it.each([
        ['unreliable', detected('de', 99, false)],
        ['mixed', detected('de', 79)],
        ['empty', { isReliable: true, languages: [] }],
    ])('uses the declaration when the detection is %s', async (_name, result) => {
        document.documentElement.lang = 'en-GB'
        detectLanguage.mockResolvedValue(result)
        await start(`<p>${prose}</p>`)
        expect(languages()).toEqual(['en-GB'])
    })
    it('falls back to auto, and to the language of an element first', async () => {
        detectLanguage.mockRejectedValue(new Error('unavailable'))
        await start(`<p>${prose}</p><p lang="fr">device</p>`)
        expect(languages()).toEqual(['auto', 'fr'])
    })
    it('tries again when much more text arrives and matches everything with the new language', async () => {
        document.documentElement.lang = 'en'
        detectLanguage.mockImplementation((text) => Promise.resolve(detected('de', 99, text.length > 100)))
        await start('<main><p>device</p></main>')
        expect(languages()).toEqual(['en'])
        document.querySelector('main')!.insertAdjacentHTML('beforeend', `<p>${prose} ${prose}</p>`)
        await settle()
        expect(languages().slice(-2)).toEqual(['de', 'de'])
        expect(marked()).toEqual(['device', 'device', 'device'])
    })
    it('detects again after a refresh and when the page changes its declaration', async () => {
        await start(`<p>${prose}</p>`)
        detectLanguage.mockResolvedValue(detected('de'))
        handle!.refresh({ accentColor: null })
        await settle()
        expect(languages()).toEqual(['en', 'de'])
        detectLanguage.mockResolvedValue(detected('de', 10))
        document.documentElement.lang = 'fr'
        await settle()
        expect(languages()).toEqual(['en', 'de', 'fr'])
    })
})
