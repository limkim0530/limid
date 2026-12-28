import { describe, expect, it } from 'vitest'
import { codeRenderer } from './code-renderer'
import { mathRenderer } from './math-renderer'
import { codeLanguage, MAX_CODE_LENGTH, MAX_MATH_LENGTH } from './renderer-api'

describe('MathML renderer', () => {
    it('renders fractions, powers, sums and matrices as native MathML', () => {
        const element = document.createElement('span')
        const tex = String.raw`\frac{x^2}{2}+\sum_{i=1}^{n}i+\begin{pmatrix}a&b\\c&d\end{pmatrix}`
        expect(mathRenderer.render(element, tex, true)).toBe(true)
        expect(element.querySelector('math')?.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML')
        expect(element.querySelector('math')?.getAttribute('display')).toBe('block')
        expect(element.querySelector('mfrac')).not.toBeNull()
        expect(element.querySelector('msup')).not.toBeNull()
        expect(element.querySelector('mtable')).not.toBeNull()
        expect(element.querySelector('annotation')?.textContent).toBe(tex)
        expect(element.querySelector('img, a, svg, style, link, [src], [href]')).toBeNull()
    })

    it('preserves the fallback for malformed, oversized and expanding math', () => {
        for (const tex of [String.raw`\frac{1}{`, String.raw`\def\x{\x}\x`, 'x'.repeat(MAX_MATH_LENGTH + 1)]) {
            const element = document.createElement('span')
            element.textContent = 'fallback'
            expect(mathRenderer.render(element, tex, false), tex.slice(0, 60)).toBe(false)
            expect(element.textContent).toBe('fallback')
        }
    })

    it('rejects trusted HTML, links and images without creating active nodes', () => {
        for (const tex of [String.raw`\href{javascript:alert(1)}{x}`, String.raw`\url{https://example.com}`, String.raw`\includegraphics{https://example.com/x.png}`, String.raw`\htmlStyle{color:red}{x}`]) {
            const element = document.createElement('span')
            element.textContent = tex
            expect(mathRenderer.render(element, tex, false), tex).toBe(false)
            expect(element.textContent).toBe(tex)
            expect(element.querySelector('a, img, svg, [style], [src], [href]')).toBeNull()
        }
    })

    it('does not share macros across formulas', () => {
        const element = document.createElement('span')
        expect(mathRenderer.render(element, String.raw`\gdef\myword{x}\myword`, false)).toBe(true)
        expect(mathRenderer.render(element, String.raw`\myword`, false)).toBe(false)
    })
})

describe('code renderer', () => {
    it('highlights supported aliases and preserves the exact source text', () => {
        for (const [language, source] of [['JS', 'const answer = "hello";'], ['ts', 'const value: number = 42;'], ['py', 'def hello():\n    return "world"'], ['json', '{"answer": 42}'], ['html', '<script>alert(1)</script><img onerror="alert(1)">'], ['sh', 'echo "$HOME"'], ['sql', 'SELECT name FROM users;']]) {
            const element = document.createElement('code')
            expect(codeRenderer.render(element, source!, language!)).toBe(true)
            expect(element.textContent).toBe(source)
            expect(element.querySelector('span')).not.toBeNull()
            expect(element.querySelector('script, img, a, [onclick], [onerror], [style]')).toBeNull()
        }
    })

    it('keeps unknown languages, prototype keys, Mermaid and oversized code plain', () => {
        for (const [language, text] of [['__proto__', 'x'], ['constructor', 'x'], ['mermaid', 'graph TD; A-->B'], ['unlisted', 'x'], ['js', 'x'.repeat(MAX_CODE_LENGTH + 1)]]) {
            const element = document.createElement('code')
            element.textContent = text!
            expect(codeRenderer.render(element, text!, language!)).toBe(false)
            expect(element.textContent).toBe(text)
        }
        expect(codeLanguage(undefined)).toBeUndefined()
        expect(codeLanguage('TS title')).toBe('typescript')
    })
})
