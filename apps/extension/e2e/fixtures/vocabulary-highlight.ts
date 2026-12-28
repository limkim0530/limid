import type { Settings, VocabularyItemV1 } from '@limid/contracts'
import type { BrowserContext, Frame, Page } from '@playwright/test'
import { HIGHLIGHT_NAME } from '../../src/features/vocabulary-highlight/highlight-style'
import { vocabularyKey } from '../../src/test-utils/vocabulary-key'
import { expect, waitForKernelReady } from './extension'

/** Pages of a site that does not exist: every request is answered here, never by the network. */
export const READER_ORIGIN = 'http://reader.test'
const document_ = (body: string, lang = 'en') => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>Reader</title>
<style>body{font:18px/1.7 Georgia,serif;margin:0 auto;padding:32px;max-width:680px}</style></head><body>${body}</body></html>`
/** Enough ordinary text for the browser to name the language. */
const ENGLISH = 'People read long articles on the web every day, and they often meet the same words again in a different sentence.'
const GERMAN = 'Viele Menschen lesen jeden Tag lange Artikel im Netz und begegnen dabei immer wieder denselben Wörtern in neuen Sätzen.'
export const LONG_PAGE_PARAGRAPHS = 3_000

const PAGES: Record<string, { body: string; headers?: Record<string, string> }> = {
    '/article': { body: document_(`<h1>Reading</h1><p id="first">The device is new. ${ENGLISH}</p><p id="phrase">Please <b>take</b> <a href="#x">care
        of</a> the ice cream, not the artful smart ice.</p>
        <pre>device</pre><p>Run <code>device</code> or <button>device</button> <span contenteditable="true">device</span></p><p id="last">DEVICE</p>`) },
    '/german': { body: document_(`<h1>Artikel</h1><p>${GERMAN}</p><p id="gift">Das Gift wirkt schnell.</p><p id="quote" lang="en">A gift for you.</p>`) },
    '/strict': { body: document_(`<p>The device is new. ${ENGLISH}</p>`), headers: { 'content-security-policy': "default-src 'none'; require-trusted-types-for 'script'" } },
    '/long': { body: document_(`<main>${Array.from({ length: LONG_PAGE_PARAGRAPHS }, (_, index) => `<p id="p${index}">Paragraph ${index} about a device. ${ENGLISH}</p>`).join('')}</main>`) },
    // The structure of a banner on github.com, whose heading was skipped at first, next to what must stay unmarked.
    '/banner': { body: document_(`<p>${ENGLISH}</p><div class="banner"><span style="display:flex;flex-direction:column"><span aria-hidden="true"><span>The device app</span><span
        style="display:inline-block">New</span></span><span>An ice cream desktop experience.</span></span></div>
        <div role="presentation" aria-hidden="true"><div>const device = 1</div></div><i class="material-icons" aria-hidden="true">device</i>`) },
    '/frame': { body: document_(`<p>${ENGLISH}</p><iframe name="child" src="http://embed.test/article" width="600" height="400"></iframe>`) },
}

export async function serveReader(context: BrowserContext): Promise<void> {
    await context.route(/^http:\/\/(?:reader|embed)\.test\//, (route) => {
        const page = PAGES[new URL(route.request().url()).pathname]
        return page ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: page.body, ...(page.headers ? { headers: page.headers } : {}) }) : route.fulfill({ status: 404, body: '' })
    })
}

export async function openReader(context: BrowserContext, extensionId: string, path: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(READER_ORIGIN + path)
    await waitForKernelReady(page, extensionId)
    return page
}

/** The marked texts as the page itself sees them, in document order. */
export function markedWords(frame: Page | Frame): Promise<string[]> {
    return frame.evaluate((name) => {
        const highlight = CSS.highlights.get(name) as Set<AbstractRange> | undefined
        const ranges = [...highlight ?? []].filter(({ startContainer }) => startContainer.isConnected).map(({ startContainer, startOffset, endContainer, endOffset }) => {
            const range = document.createRange()
            range.setStart(startContainer, startOffset)
            range.setEnd(endContainer, endOffset)
            return range
        })
        return ranges.sort((left, right) => left.compareBoundaryPoints(Range.START_TO_START, right)).map((range) => range.toString().replace(/\s+/g, ' '))
    }, HIGHLIGHT_NAME)
}

export async function expectMarked(frame: Page | Frame, words: string[]): Promise<void> {
    await expect.poll(() => markedWords(frame)).toEqual(words)
}

export async function changeSettings(options: Page, change: { highlight?: boolean; paused?: boolean; excluded?: string[]; autoTargets?: Settings['translation']['autoTargets'] }): Promise<void> {
    await options.evaluate(async ({ highlight, paused, excluded, autoTargets }) => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        if (highlight !== undefined) settings.vocabulary.highlight = highlight
        if (paused !== undefined) settings.sites.paused = paused
        if (excluded !== undefined) settings.sites.excluded = excluded
        if (autoTargets !== undefined) settings.translation.autoTargets = autoTargets
        settings.revision += 1
        await chrome.storage.local.set({ settings })
    }, change)
}

export const savedWord = (term: string, sourceLanguage = 'en'): VocabularyItemV1 => ({
    schemaVersion: 1, id: `test-${sourceLanguage}-${term.replaceAll(' ', '-')}`, dedupeKey: vocabularyKey(term, sourceLanguage), term,
    description: 'explained', sourceLanguage, targetLanguage: 'zh-Hans', createdAt: 1_000, updatedAt: 2_000, reviewCount: 0,
})
