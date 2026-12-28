import katex from 'katex'
import { MAX_MATH_LENGTH, type MathRenderer } from './renderer-api'

/** Native MathML needs no KaTeX fonts or stylesheet, including inside a ShadowRoot (Chrome 116+). */
export const mathRenderer: MathRenderer = {
    render(element, text, display) {
        if (text.length > MAX_MATH_LENGTH) return false
        const output = element.ownerDocument.createElement('span')
        let untrusted = false
        try {
            katex.render(text, output, {
                output: 'mathml', displayMode: display, strict: 'error',
                // Same policy as trust:false, with detection so the caller can retain the source.
                trust: () => { untrusted = true; return false },
                throwOnError: true, maxExpand: 200, maxSize: 20, macros: {},
            })
            // Unsupported trust commands can yield error-coloured text without throwing.
            if (untrusted || !output.querySelector('math') || output.querySelector('a, img, svg, [href], [src], [style]')) return false
            element.replaceChildren(...output.childNodes)
            return true
        } catch {
            return false
        }
    },
}
