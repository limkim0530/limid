import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lexMarkdown } from '../markdown/lex-markdown'
import { loadPageMarkdownLexer, type MarkdownLexer } from '../markdown/markdown-lexer-api'
import { createMarkdownView } from '../markdown/MarkdownView'
import { deferred } from '../../test-utils/vocabulary'
import { ResultView, STREAMING_MARKDOWN_LIMIT } from './ResultView'
import type { TranslationViewState } from './use-translation'

vi.mock('../markdown/markdown-lexer-api', () => ({ loadPageMarkdownLexer: vi.fn() }))

const MarkdownView = createMarkdownView({ lex: lexMarkdown })

let root: Root
let element: HTMLDivElement

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})

afterEach(async () => {
    vi.useRealTimers()
    await act(async () => { root.unmount() })
    element.remove()
})

async function render(text: string, status: TranslationViewState['status'], markdown = true): Promise<void> {
    await act(async () => { root.render(<ResultView text={text} status={status} markdown={markdown} renderer={MarkdownView} />) })
}

describe('ResultView', () => {
    it('renders plain text when the switch is off', async () => {
        await render('**bold**', 'completed', false)
        expect(element.querySelector('.ai-markdown')).toBeNull()
        expect(element.querySelector('.plain')?.textContent).toBe('**bold**')
    })

    it('renders Markdown in the terminal state', async () => {
        await render('**bold**', 'completed')
        expect(element.querySelector('.ai-markdown strong')?.textContent).toBe('bold')
    })

    it('falls back to plain text above the streaming limit and back to Markdown when complete', async () => {
        const large = '**x** ' + 'a'.repeat(STREAMING_MARKDOWN_LIMIT)
        await render(large, 'streaming')
        expect(element.querySelector('.plain')).not.toBeNull()
        expect(element.querySelector('strong')).toBeNull()
        await render(large, 'completed')
        expect(element.querySelector('.ai-markdown strong')).not.toBeNull()
    })

    it('coalesces streaming deltas and renders the terminal text immediately', async () => {
        vi.useFakeTimers()
        await render('one', 'streaming')
        await render('one two', 'streaming')
        await render('one two three', 'streaming')
        // Not yet flushed: only the initial value is on screen.
        expect(element.textContent).toBe('one')
        await act(async () => { vi.advanceTimersByTime(70) })
        expect(element.textContent).toBe('one two three')
        await render('one two three **done**', 'completed')
        expect(element.querySelector('strong')?.textContent).toBe('done')
    })

    it('shows the raw text until the packaged lexer arrives, loads it once and then follows text changes at once', async () => {
        const script = deferred<MarkdownLexer>()
        vi.mocked(loadPageMarkdownLexer).mockReturnValue(script.promise)
        const show = (text: string) => act(async () => { root.render(<>{['a', 'b'].map((key) => <ResultView key={key} text={text} status="completed" markdown />)}</>) })
        const shown = () => ({ formatted: [...element.querySelectorAll('.ai-markdown strong')].map((node) => node.textContent), raw: [...element.querySelectorAll('.plain')].map((node) => node.textContent) })
        await show('**lazy**')
        expect(shown()).toEqual({ formatted: [], raw: ['**lazy**', '**lazy**'] })
        script.resolve({ lex: lexMarkdown })
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve() })
            expect(shown()).toEqual({ formatted: ['lazy', 'lazy'], raw: [] })
        })
        await show('**next**')
        expect(shown()).toEqual({ formatted: ['next', 'next'], raw: [] })
        expect(loadPageMarkdownLexer).toHaveBeenCalledTimes(1)
    })
})
