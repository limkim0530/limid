import { HIGHLIGHT_NAME, highlightCss } from './highlight-style'
import type { MatchText } from './match-client'
import { collectRuns, createTextWalker, isIgnored, marksInRun, textBlock, type TextMark, type TextRun } from './page-text'
import type { VocabularyHighlightAppearance, VocabularyHighlightHandle } from './vocabulary-highlight-api'

export interface VocabularyHighlightDeps extends VocabularyHighlightAppearance {
    match(texts: readonly MatchText[]): Promise<number[][]>
    detectLanguage(text: string): Promise<{ isReliable: boolean; languages: { language: string; percentage: number }[] }>
}

/**
 * One screen above and below, also inside scrolling areas (`scrollMargin`, Chrome 120). With `delay` the browser checks the
 * blocks every 100 ms instead of in every frame, which costs milliseconds on pages with thousands of paragraphs.
 */
const NEAR = { rootMargin: '100% 0px', scrollMargin: '100% 0px', delay: 100 }
const CHANGE_DELAY = 200
/** Every change of the registry makes the browser compute all marks again, so changes while scrolling are applied together. */
const MARK_DELAY = 100
const SLICE_TIME = 8
/** More changed nodes than this between two updates are not tracked one by one. */
const MAX_CHANGES = 2_000
const BATCH_TEXTS = 200
const BATCH_CHARACTERS = 200_000
const MAX_RETRIES = 3
const RETRY_DELAY = 1_000
const SAMPLE_LENGTH = 4_000
/** Shorter texts are mostly menus and labels, which say little about the language of the page. */
const PROSE_LENGTH = 25

interface Block {
    /** Grows with every change of the text; an answer for an older version is dropped. */
    version: number
    /** The version and generation the marks belong to. */
    matched?: { version: number; generation: number }
    marks: TextMark[]
    /** What is registered now; differs from `marks` until the next update of the registry. */
    shown: TextMark[]
}

/**
 * Marks saved words in this document. The page's own nodes are never changed: marks are ranges in the CSS highlight
 * registry. Text is collected and matched only near the viewport, because every registered range makes later layout
 * more expensive. The worker answers with positions; the vocabulary itself never arrives here.
 */
export function mountVocabularyHighlight(deps: VocabularyHighlightDeps): VocabularyHighlightHandle {
    const highlight = new Highlight()
    // Marks of the page itself and of search tools stay on top.
    highlight.priority = -1
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(highlightCss(deps.accentColor))

    const blocks = new WeakMap<Element, Block>()
    const owners = new WeakMap<Node, Block>()
    const near = new Set<Element>()
    const waiting = new Set<Element>()
    let stopped = false
    /** One look at the whole page. Marks of earlier generations stay visible but are not used again. */
    let generation = 0

    /** A page may replace its style sheets or clear the registry; both are only checked when marks are added. */
    const install = (): void => {
        if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
        if (CSS.highlights.get(HIGHLIGHT_NAME) !== highlight) CSS.highlights.set(HIGHLIGHT_NAME, highlight)
    }
    const unapplied = new Set<Element>()
    let applied = -MARK_DELAY
    let applying: ReturnType<typeof setTimeout> | undefined
    const applyMarks = (): void => {
        applying = undefined
        applied = performance.now()
        for (const element of unapplied) {
            const block = blocks.get(element)
            if (!block) continue
            for (const { range } of block.shown) highlight.delete(range)
            block.shown = near.has(element) ? block.marks : []
            for (const { range } of block.shown) highlight.add(range)
        }
        unapplied.clear()
        if (highlight.size > 0) install()
    }
    const updateMarks = (element: Element): void => {
        unapplied.add(element)
        applying ??= setTimeout(applyMarks, Math.max(0, applied + MARK_DELAY - performance.now()))
    }

    // Language of the page. Nothing is matched before the first answer.
    let language: string | undefined
    let detected = false
    let detection = 0
    let prose = ''
    let labels = ''
    let sampled = 0
    const sample = (text: string): void => {
        const line = text.trim()
        if (detected || prose.length >= SAMPLE_LENGTH) return
        if (line.length >= PROSE_LENGTH) prose += line.slice(0, SAMPLE_LENGTH) + '\n'
        else if (labels.length < SAMPLE_LENGTH) labels += line + '\n'
    }
    const settleLanguage = async (): Promise<void> => {
        const text = (prose + labels).slice(0, SAMPLE_LENGTH)
        // Text that arrives later gets another try once there is enough of it to change the answer.
        if (detected || sampled > 0 && text.length < sampled * 2) return
        sampled = Math.max(text.length, 1)
        const current = ++detection
        const result = text ? await deps.detectLanguage(text).catch(() => undefined) : undefined
        if (stopped || current !== detection) return
        const leading = result?.isReliable ? result.languages[0] : undefined
        detected = leading !== undefined && leading.percentage >= 80
        const next = [detected ? leading?.language : undefined, document.documentElement.lang, document.body?.lang].find(Boolean) ?? 'auto'
        if (language !== undefined && language !== next) outdate()
        language = next
        void matchWaiting()
    }

    /** Everything known is from an earlier look; blocks near the viewport are matched again at once, others when they get there. */
    const outdate = (): void => {
        generation += 1
        for (const element of near) waiting.add(element)
    }

    /** A new look at everything, including the language of the page. Marks stay until their block has a new answer. */
    const restart = (): void => {
        outdate()
        detection += 1
        language = undefined
        detected = false
        prose = labels = ''
        sampled = 0
        scanPage()
    }

    const changed = (element: Element): void => {
        const block = blocks.get(element)
        if (!block) return
        block.version += 1
        if (near.has(element)) waiting.add(element)
    }

    // 1. Find the blocks with text, a few milliseconds at a time.
    const roots: Node[] = []
    let walker: TreeWalker | undefined
    let lastBlock: Element | undefined
    let interruptions = 0
    let idle: number | undefined
    const found = (text: Text): void => {
        sample(text.data)
        const element = textBlock(text)
        if (!element || element === lastBlock) return
        lastBlock = element
        if (blocks.has(element)) return
        blocks.set(element, { version: 0, marks: [], shown: [] })
        viewport.observe(element)
    }
    const scan = (): void => {
        idle = undefined
        if (stopped || document.hidden) return
        if (walker && !(walker.root.isConnected && walker.root.contains(walker.currentNode))) {
            // The page removed the node where the last slice ended.
            roots.unshift(walker.root)
            walker = undefined
            interruptions += 1
        }
        // A page that keeps interrupting is read in one go instead of from the start forever.
        const end = interruptions > MAX_RETRIES ? Infinity : performance.now() + SLICE_TIME
        while (performance.now() < end) {
            if (walker) {
                const text = walker.nextNode()
                if (text) found(text as Text)
                else walker = undefined
                continue
            }
            const root = roots.shift()
            if (!root) {
                lastBlock = undefined
                interruptions = 0
                void settleLanguage()
                return
            }
            if (!document.body?.contains(root) || isIgnored(root)) continue
            if (root.nodeType === Node.TEXT_NODE) found(root as Text)
            else if (root.nodeType === Node.ELEMENT_NODE) walker = createTextWalker(root as Element)
        }
        if (sampled === 0 && prose.length >= SAMPLE_LENGTH) void settleLanguage()
        scheduleScan()
    }
    const scheduleScan = (): void => { idle ??= requestIdleCallback(scan, { timeout: 500 }) }
    const scanPage = (): void => {
        walker = undefined
        roots.splice(0, roots.length, ...(document.body ? [document.body] : []))
        scheduleScan()
    }

    // 2. Only blocks near the viewport are matched and marked.
    const viewport = new IntersectionObserver((entries) => {
        if (stopped) return
        for (const { target, isIntersecting } of entries) {
            const block = blocks.get(target)
            if (!block) continue
            if (isIntersecting) {
                near.add(target)
                if (block.matched?.version !== block.version || block.matched.generation !== generation || isIgnored(target)) {
                    block.marks = []
                    waiting.add(target)
                }
            } else {
                near.delete(target)
                waiting.delete(target)
            }
            if (block.marks.length + block.shown.length > 0) updateMarks(target)
        }
        void matchWaiting()
    }, NEAR)

    // 3. Ask the worker, one batch at a time.
    let busy = false
    let failures = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    interface Job { element: Element; block: Block; version: number; runs: TextRun[]; first: number }
    const takeBatch = (pageLanguage: string): { jobs: Job[]; texts: MatchText[] } => {
        const jobs: Job[] = []
        const texts: MatchText[] = []
        let characters = 0
        for (const element of waiting) {
            waiting.delete(element)
            const block = blocks.get(element)
            if (!block || !near.has(element)) continue
            if (isIgnored(element)) {
                // Without an answer it is matched again when it is no longer ignored.
                block.marks = []
                delete block.matched
                updateMarks(element)
                continue
            }
            const runs = collectRuns(element)
            jobs.push({ element, block, version: block.version, runs, first: texts.length })
            for (const run of runs) {
                texts.push({ text: run.text, language: run.language === '' ? pageLanguage : run.language })
                characters += run.text.length
            }
            if (texts.length >= BATCH_TEXTS || characters >= BATCH_CHARACTERS) break
        }
        return { jobs, texts }
    }
    const matchWaiting = async (): Promise<void> => {
        if (busy || retry !== undefined) return
        busy = true
        while (!stopped && language !== undefined && !document.hidden && waiting.size > 0) {
            const current = generation
            const { jobs, texts } = takeBatch(language)
            const matches = await deps.match(texts).catch(() => undefined)
            if (stopped) break
            if (!matches) {
                failures += 1
                if (failures > MAX_RETRIES) {
                    // Give up until something changes; the marks already shown stay.
                    failures = 0
                    waiting.clear()
                    break
                }
                for (const { element } of jobs) if (near.has(element)) waiting.add(element)
                retry = setTimeout(() => {
                    retry = undefined
                    void matchWaiting()
                }, RETRY_DELAY * failures)
                break
            }
            failures = 0
            for (const { element, block, version, runs, first } of jobs) {
                if (current !== generation || version !== block.version) continue
                block.marks = runs.flatMap((run, index) => marksInRun(run, matches[first + index] ?? []))
                block.matched = { version, generation }
                for (const { nodes } of block.marks) for (const node of nodes) owners.set(node, block)
                if (block.marks.length + block.shown.length > 0) updateMarks(element)
            }
        }
        busy = false
    }

    // 4. Follow changes of the page.
    const changes = new Set<Node>()
    const added = new Set<Node>()
    const switched = new Set<Node>()
    let everything = false
    let pending: ReturnType<typeof setTimeout> | undefined
    const applyChanges = (): void => {
        pending = undefined
        if (stopped || document.hidden) return
        if (everything) {
            everything = false
            restart()
        } else {
            for (const node of changes) {
                const element = document.body?.contains(node) ? textBlock(node) : undefined
                if (element) changed(element)
            }
            for (const node of switched) for (const element of near) if (node.contains(element)) changed(element)
            if (added.size > 0) {
                roots.push(...added)
                scheduleScan()
            }
        }
        changes.clear()
        added.clear()
        switched.clear()
        void matchWaiting()
    }
    const scheduleChanges = (): void => { pending ??= setTimeout(applyChanges, CHANGE_DELAY) }
    /** Ranges keep their offsets when the text under them is replaced, so these marks go before the next paint. */
    const dropMarks = (node: Node): void => {
        const block = owners.get(node)
        if (!block) return
        const intact = ({ nodes }: TextMark): boolean => !nodes.includes(node)
        for (const mark of block.shown) if (!intact(mark)) highlight.delete(mark.range)
        block.shown = block.shown.filter(intact)
        block.marks = block.marks.filter(intact)
    }
    const mutations = new MutationObserver((records) => {
        for (const { type, target, addedNodes, attributeName } of records) {
            if (type === 'characterData') dropMarks(target)
            if (type === 'attributes') {
                // Text below may use another language now, also far from the viewport.
                if (attributeName === 'lang') everything = true
                else {
                    switched.add(target)
                    added.add(target)
                }
                continue
            }
            changes.add(target)
            for (const node of addedNodes) added.add(node)
        }
        if (changes.size + added.size > MAX_CHANGES) everything = true
        if (everything) for (const set of [changes, added, switched]) set.clear()
        scheduleChanges()
    })

    const onVisibility = (): void => {
        if (document.hidden) return
        if (changes.size + added.size > 0 || everything) scheduleChanges()
        if (walker || roots.length > 0) scheduleScan()
        void matchWaiting()
    }
    document.addEventListener('visibilitychange', onVisibility)
    // The document node outlives a replaced <html> or <body>.
    mutations.observe(document, { childList: true, characterData: true, subtree: true, attributeFilter: ['lang', 'contenteditable'] })
    scanPage()

    return {
        refresh({ accentColor }) {
            if (stopped) return
            sheet.replaceSync(highlightCss(accentColor))
            restart()
        },
        stop() {
            stopped = true
            viewport.disconnect()
            mutations.disconnect()
            document.removeEventListener('visibilitychange', onVisibility)
            clearTimeout(retry)
            clearTimeout(pending)
            clearTimeout(applying)
            if (idle !== undefined) cancelIdleCallback(idle)
            highlight.clear()
            if (CSS.highlights.get(HIGHLIGHT_NAME) === highlight) CSS.highlights.delete(HIGHLIGHT_NAME)
            document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet)
        },
    }
}
