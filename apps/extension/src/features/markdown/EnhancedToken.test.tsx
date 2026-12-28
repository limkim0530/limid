import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lexMarkdown } from './lex-markdown'
import { createMarkdownView } from './MarkdownView'
import { loadCodeRenderer, loadMathRenderer } from './renderers/load-renderer'
import type * as RendererLoaders from './renderers/load-renderer'
import type { MathRenderer } from './renderers/renderer-api'
import { MAX_CODE_LENGTH, MAX_ENHANCED_BLOCKS, MAX_MATH_LENGTH } from './renderers/renderer-api'
import { ResultView } from '../translation/ResultView'

vi.mock('./renderers/load-renderer', async (importOriginal) => ({ ...await importOriginal<typeof RendererLoaders>(), loadCodeRenderer: vi.fn(), loadMathRenderer: vi.fn() }))

const MarkdownView = createMarkdownView({ lex: lexMarkdown })

let root: Root
let element: HTMLDivElement
const math = { render: vi.fn((host: HTMLElement, text: string) => { host.textContent = `math:${text}`; return true }) }
const code = { render: vi.fn((host: HTMLElement, text: string) => { host.textContent = text; return true }) }

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    vi.mocked(loadMathRenderer).mockResolvedValue(math)
    vi.mocked(loadCodeRenderer).mockResolvedValue(code)
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

async function render(text: string): Promise<void> {
    await act(async () => { root.render(<MarkdownView text={text} />) })
}

describe('optional rendering lifecycle', () => {
    it('does not load either renderer for plain Markdown or unknown code languages', async () => {
        await render('**Hello**\n\n```unknown\nx\n```\n\n```mermaid\ngraph TD\n```')
        expect(loadMathRenderer).not.toHaveBeenCalled()
        expect(loadCodeRenderer).not.toHaveBeenCalled()
    })

    it('only loads the renderer matching the content', async () => {
        await render('$x$')
        expect(loadMathRenderer).toHaveBeenCalledTimes(1)
        expect(loadCodeRenderer).not.toHaveBeenCalled()
        expect(element.querySelector('[data-enhanced="math"]')?.textContent).toBe('math:x')
        await render('```ts\nconst x = 1\n```')
        expect(loadCodeRenderer).toHaveBeenCalledTimes(1)
        expect(element.querySelector('code')?.getAttribute('data-lang')).toBe('ts')
    })

    it('waits until completion and removes enhancement for partial results', async () => {
        const text = '$x$\n\n```js\nconst x = 1\n```'
        for (const status of ['streaming', 'cancelled', 'failed'] as const) {
            await act(async () => { root.render(<ResultView text={text} status={status} markdown renderer={MarkdownView} />) })
            expect(loadMathRenderer).not.toHaveBeenCalled()
            expect(loadCodeRenderer).not.toHaveBeenCalled()
            expect(element.textContent).toContain('$x$')
        }
        await act(async () => { root.render(<ResultView text={text} status="completed" markdown renderer={MarkdownView} />) })
        expect(math.render).toHaveBeenCalledTimes(1)
        expect(code.render).toHaveBeenCalledTimes(1)
        await act(async () => { root.render(<ResultView text={text} status="completed" markdown={false} renderer={MarkdownView} />) })
        expect(element.querySelector('.plain')?.textContent).toBe(text)
        expect(element.querySelector('[data-enhanced]')).toBeNull()
    })

    it('keeps source when a renderer cannot load or refuses the input', async () => {
        vi.mocked(loadMathRenderer).mockRejectedValueOnce(new Error('unavailable'))
        await render('$x$')
        expect(element.textContent).toBe('$x$')
        expect(element.querySelector('[data-enhanced]')).toBeNull()
        vi.mocked(loadMathRenderer).mockResolvedValueOnce({ render: () => false })
        await render('$y$')
        expect(element.textContent).toBe('$y$')
    })

    it('ignores a renderer that arrives after the content changed or was closed', async () => {
        let resolve: ((renderer: MathRenderer) => void) | undefined
        vi.mocked(loadMathRenderer).mockReturnValueOnce(new Promise((done) => { resolve = done }))
        await render('$old$')
        await render('new result')
        await act(async () => { resolve?.(math) })
        expect(element.textContent).toBe('new result')
        expect(math.render).not.toHaveBeenCalled()
    })

    it('limits enhanced blocks and skips oversized math and code without loading', async () => {
        await render('$' + 'x'.repeat(MAX_MATH_LENGTH + 1) + '$\n\n```js\n' + 'x'.repeat(MAX_CODE_LENGTH + 1) + '\n```')
        expect(loadMathRenderer).not.toHaveBeenCalled()
        expect(loadCodeRenderer).not.toHaveBeenCalled()
        await render(Array.from({ length: MAX_ENHANCED_BLOCKS + 3 }, (_, index) => `$x_${index}$`).join(' '))
        expect(math.render).toHaveBeenCalledTimes(MAX_ENHANCED_BLOCKS)
        expect(element.textContent).toContain(`$x_${MAX_ENHANCED_BLOCKS + 2}$`)
    })
})
