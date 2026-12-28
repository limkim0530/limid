import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_ACCENT, highlightCss } from './highlight-style'

describe('highlightCss', () => {
    it('uses the palette accent or the user accent, on screen only', () => {
        const palette = readFileSync(resolve(import.meta.dirname, '../../ui/palette.css'), 'utf8')
        expect(/--ai-accent: (#[0-9a-f]{6});/.exec(palette)?.[1]).toBe(DEFAULT_ACCENT)
        expect(highlightCss(null)).toContain(DEFAULT_ACCENT)
        const custom = highlightCss('#aa00ff')
        expect(custom).toContain('#aa00ff')
        expect(custom).not.toContain(DEFAULT_ACCENT)
        expect(custom.match(/@media [^{]+/g)?.every((query) => query.startsWith('@media screen'))).toBe(true)
    })
    it('draws one line under the whole word, also under letters like g and p', () => {
        expect(highlightCss(null)).toContain('text-decoration-skip-ink: none')
    })
    it('leaves the text color to the page except in forced colors', () => {
        const [normal = '', forced = ''] = highlightCss(null).split('@media screen and (forced-colors: active)')
        expect(normal).not.toMatch(/[^-]color: /)
        expect(forced).toContain('color: MarkText; background-color: Mark')
    })
})
