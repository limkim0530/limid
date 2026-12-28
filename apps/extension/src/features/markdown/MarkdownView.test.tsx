import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lexMarkdown } from './lex-markdown'
import { createMarkdownView, renderMarkdownTokens } from './MarkdownView'
import { safeHref } from './safe-url'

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
    await act(async () => { root.unmount() })
    element.remove()
})

async function render(text: string): Promise<HTMLElement> {
    await act(async () => { root.render(<MarkdownView text={text} />) })
    const view = element.querySelector<HTMLElement>('.ai-markdown')
    if (!view) throw new Error('missing .ai-markdown')
    return view
}

describe('safeHref', () => {
    it('allows only absolute http, https and mailto', () => {
        expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
        expect(safeHref('http://example.com')).toBe('http://example.com/')
        expect(safeHref('mailto:someone@example.com')).toBe('mailto:someone@example.com')
        for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,hi', 'vbscript:x', '/relative', 'relative/path', '#anchor', '', ' ', 'ht tp://x', 'file:///etc/passwd', 'chrome://settings']) {
            expect(safeHref(bad), bad).toBeUndefined()
        }
        expect(safeHref(undefined)).toBeUndefined()
        expect(safeHref(null)).toBeUndefined()
    })
})

describe('MarkdownView allow list', () => {
    it('renders headings as levelled headings without page outline tags', async () => {
        const view = await render('# Title\n\n## Sub\n\n####### seven')
        const headings = view.querySelectorAll('[role="heading"]')
        expect(headings).toHaveLength(2)
        expect(headings[0]?.getAttribute('aria-level')).toBe('1')
        expect(headings[1]?.getAttribute('aria-level')).toBe('2')
        expect(view.querySelector('h1, h2, h3')).toBeNull()
        expect(view.textContent).toContain('####### seven')
    })

    it('renders paragraphs, emphasis, strikethrough, inline code and line breaks', async () => {
        const view = await render('Hello **bold** and *em* and ~~gone~~ and `code`.  \nnext line\n\nSecond')
        expect(view.querySelectorAll('p')).toHaveLength(2)
        expect(view.querySelector('strong')?.textContent).toBe('bold')
        expect(view.querySelector('em')?.textContent).toBe('em')
        expect(view.querySelector('del')?.textContent).toBe('gone')
        expect(view.querySelector('code')?.textContent).toBe('code')
        expect(view.querySelector('br')).not.toBeNull()
    })

    it('renders fenced code with the language only in data-lang', async () => {
        const view = await render('```ts title\nconst a = "<b>"\n```')
        const code = view.querySelector('pre code')
        expect(code?.getAttribute('data-lang')).toBe('ts')
        expect(code?.className).toBe('')
        expect(code?.textContent).toBe('const a = "<b>"')
        expect(view.querySelector('b')).toBeNull()
    })

    it.each(['\n', '\r\n'])('preserves changelog lines and paragraphs with %j, including a split streaming newline', async newline => {
        const lines = ['更新日志最新动态', '通过 REST API 下载 GitHub Enterprise Server 许可证', '每周 AI 扫描', '', 'View changelog →']
        const text = lines.join(newline)
        // CR can arrive at the end of one delta; the completed prefix must agree with the final document.
        const split = text.indexOf(newline) + 1
        await render(text.slice(0, split))
        const view = await render(text)
        expect(view.querySelectorAll('p')).toHaveLength(2)
        expect(view.querySelectorAll('br')).toHaveLength(2)
        expect(Array.from(view.querySelector('p')!.childNodes, node => node.nodeName === 'BR' ? '\n' : node.textContent).join('')).toBe(lines.slice(0, 3).join('\n'))
        expect(view.querySelectorAll('p')[1]?.textContent).toBe(lines[4])
    })

    it('renders ordered, unordered and task lists', async () => {
        const view = await render('- a\n- b\n\n3. x\n4. y\n\n- [ ] todo\n- [x] done')
        expect(view.querySelectorAll('ul')).toHaveLength(2)
        const ol = view.querySelector('ol')
        expect(ol?.getAttribute('start')).toBe('3')
        expect(ol?.querySelectorAll('li')).toHaveLength(2)
        const boxes = view.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
        expect(boxes).toHaveLength(2)
        expect(boxes[0]?.disabled).toBe(true)
        expect(boxes[0]?.checked).toBe(false)
        expect(boxes[1]?.checked).toBe(true)
    })

    it('renders blockquotes, tables with alignment and rules', async () => {
        const view = await render('> quoted\n\n| a | b | c |\n| :-- | :-: | --: |\n| 1 | 2 | 3 |\n\n---')
        expect(view.querySelector('blockquote')?.textContent).toContain('quoted')
        const cells = view.querySelectorAll<HTMLTableCellElement>('td')
        expect(cells).toHaveLength(3)
        expect(cells[0]?.style.textAlign).toBe('left')
        expect(cells[1]?.style.textAlign).toBe('center')
        expect(cells[2]?.style.textAlign).toBe('right')
        expect(view.querySelectorAll('th')).toHaveLength(3)
        expect(view.querySelector('hr')).not.toBeNull()
    })

    it('keeps an unclosed fence as a code block during streaming', async () => {
        const view = await render('Intro\n\n```js\nlet x = 1\nlet y')
        expect(view.querySelector('pre code')?.textContent).toBe('let x = 1\nlet y')
    })
})

describe('MarkdownView security policy', () => {
    it('renders raw HTML as literal text', async () => {
        const view = await render('<script>alert(1)</script>\n\nInline <img src=x onerror=alert(1)> and <a href="javascript:alert(1)">x</a>')
        expect(view.querySelector('script')).toBeNull()
        expect(view.querySelector('img')).toBeNull()
        expect(view.querySelector('a')).toBeNull()
        expect(view.textContent).toContain('<script>alert(1)</script>')
        expect(view.textContent).toContain('<img src=x onerror=alert(1)>')
    })

    it('drops anchors for unsafe protocols and keeps the text', async () => {
        const view = await render('[x](javascript:alert(1)) [y](data:text/html,hi) [z](/relative)')
        expect(view.querySelector('a')).toBeNull()
        expect(view.textContent).toContain('x')
        expect(view.textContent).toContain('z')
    })

    it('renders safe links with noopener and never renders images', async () => {
        const view = await render('See https://example.com and [site](http://example.org "T") and ![pic](https://img.example/a.png) and ![bad](javascript:1)')
        const anchors = view.querySelectorAll('a')
        expect(anchors).toHaveLength(3)
        for (const anchor of anchors) {
            expect(anchor.getAttribute('rel')).toContain('noopener')
            expect(anchor.getAttribute('rel')).toContain('noreferrer')
            expect(anchor.getAttribute('target')).toBe('_blank')
        }
        expect(anchors[1]?.getAttribute('title')).toBe('T')
        expect(anchors[2]?.textContent).toBe('pic')
        expect(anchors[2]?.getAttribute('href')).toBe('https://img.example/a.png')
        expect(view.querySelector('img')).toBeNull()
        expect(view.textContent).toContain('bad')
    })

    it('never produces innerHTML-style output for entities', async () => {
        const view = await render('AT&amp;T &lt;tag&gt; 5 < 6')
        expect(view.querySelector('tag')).toBeNull()
        expect(view.textContent).toContain('5 < 6')
    })
})

describe('fallbacks', () => {
    it('returns a plain paragraph when the lexer throws', () => {
        // A non-string input makes the lexer throw; the wrapper must not propagate.
        const tokens = lexMarkdown(123 as unknown as string)
        expect(tokens).toHaveLength(1)
        expect(tokens[0]?.type).toBe('paragraph')
    })

    it('renders unknown token types as their raw text', async () => {
        const nodes = renderMarkdownTokens([{ type: 'mystery', raw: '::mystery::' }])
        await act(async () => { root.render(<div>{nodes}</div>) })
        expect(element.textContent).toBe('::mystery::')
    })
})
