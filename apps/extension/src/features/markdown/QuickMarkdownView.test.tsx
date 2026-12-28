import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { deferred } from '../../test-utils/speech'
import QuickMarkdownView from './QuickMarkdownView'
import { lexMarkdown } from './lex-markdown'
import { loadMarkdownLexer, type MarkdownLexer } from './markdown-lexer-api'

vi.mock('./markdown-lexer-api', () => ({ loadMarkdownLexer: vi.fn() }))
let root: Root, element: HTMLDivElement
beforeEach(() => { vi.clearAllMocks(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); element = document.createElement('div'); document.body.append(element); root = createRoot(element) })
afterEach(async () => { await act(async () => root.unmount()); element.remove() })
const render = async (text: string, current = () => true) => { await act(async () => root.render(<LocaleProvider locale="en"><QuickMarkdownView text={text} current={current} /></LocaleProvider>)) }

describe('independent Quick Markdown display adoption', () => {
    it('keeps the entire raw text while loading, renders safe current tokens, and refuses old text after a same-Root change', async () => {
        const old = deferred<MarkdownLexer>(), next = deferred<MarkdownLexer>()
        vi.mocked(loadMarkdownLexer).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
        await render('**Old** <script>literal</script>')
        expect(element.textContent).toBe('**Old** <script>literal</script>')
        await render('**Current** [unsafe](javascript:bad) ![image](https://example.test/image.png)')
        await act(async () => old.resolve({ lex: lexMarkdown }))
        expect(element.querySelector('strong')).toBeNull()
        await act(async () => next.resolve({ lex: lexMarkdown }))
        expect(element.querySelector('strong')?.textContent).toBe('Current')
        expect(element.querySelector('img,script,[href^="javascript:"]')).toBeNull()
        expect(element.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer')
    })
    it('late success or failure for a retired task cannot change the result or focus', async () => {
        const pending = deferred<MarkdownLexer>(); vi.mocked(loadMarkdownLexer).mockReturnValue(pending.promise)
        let current = true
        await render('**Kept**', () => current)
        current = false
        const other = document.createElement('button'); element.append(other); other.focus()
        await act(async () => pending.resolve({ lex: lexMarkdown }))
        expect(element.querySelector('strong')).toBeNull(); expect(document.activeElement).toBe(other)
        await act(async () => root.unmount()); root = createRoot(element)
        const failure = deferred<MarkdownLexer>(); vi.mocked(loadMarkdownLexer).mockReturnValue(failure.promise)
        current = true; await render('**Another**', () => current); current = false
        await act(async () => failure.reject(new Error('secret unavailable')))
        expect(element.textContent).toBe('**Another**'); expect(element.textContent).not.toContain('secret')
    })
    it('a display failure keeps the full tail and explicit display retry only loads the lexer', async () => {
        const raw = '**Heading**\n' + 'long text '.repeat(39_900) + '\nFINAL-TAIL'
        vi.mocked(loadMarkdownLexer).mockRejectedValueOnce(new Error('missing')).mockResolvedValue({ lex: lexMarkdown })
        await render(raw)
        expect(element.querySelector('.plain')?.textContent).toBe(raw)
        expect(element.textContent).toContain('FINAL-TAIL')
        expect(element.querySelector('button')?.textContent).toBe('Retry display')
        await act(async () => element.querySelector('button')!.click())
        expect(loadMarkdownLexer).toHaveBeenCalledTimes(2)
        expect(element.querySelector('strong')?.textContent).toBe('Heading'); expect(element.textContent).toContain('FINAL-TAIL')
    })
    it('the lexer returns the whole source as plain tokens beyond the current display limit', () => {
        const raw = '**' + 'x'.repeat(400_001) + '**\nFINAL-TAIL'
        const tokens = lexMarkdown(raw)
        expect(tokens).toHaveLength(1); expect(tokens[0]?.raw).toBe(raw)
    })
})
