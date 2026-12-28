import { describe, expect, it } from 'vitest'
import { deriveAccentPalette } from './accent-colors'

/** Independent WCAG calculation: does not use the production helper's intermediate values or ratios. */
function ratio(first: string, second: string): number {
    const luminance = (color: string): number => {
        const channels = color.match(/[a-f\d]{2}/gi)!.map((pair) => Number.parseInt(pair, 16) / 255)
        const linear = channels.map((channel) => channel > .04045 ? ((channel + .055) / 1.055) ** 2.4 : channel / 12.92)
        return linear.reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index]!, 0)
    }
    const values = [luminance(first), luminance(second)].sort((a, b) => a - b)
    return (values[1]! + .05) / (values[0]! + .05)
}
const seeds = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#ffb000', '#aa00ff', '#25635c', '#808080', '#0a0a0a', '#777777', '#787878', '#a9a9a9', '#ababab']
const surfaces = { light: ['#ffffff', '#edf1f8', '#e7edf6', '#f6f7f9', '#f8fafc', '#f3f4f6', '#f1f4f9'], dark: ['#141a23', '#1c2431', '#18202c', '#111827', '#1f2937', '#374151', '#161a24', '#1f2533', '#10131a'] }

describe('finite, theme-aware custom accent colors', () => {
    it.each(seeds)('keeps text, both fills and focus readable for %s on every actual surface', (seed) => {
        const result = deriveAccentPalette(seed)
        for (const theme of ['light', 'dark'] as const) {
            const colors = result[theme]
            for (const background of [...surfaces[theme], colors.soft]) {
                expect(ratio(colors.accent, background)).toBeGreaterThanOrEqual(4.5)
                expect(ratio(colors.hover, background)).toBeGreaterThanOrEqual(4.5)
                expect(ratio(colors.focus, background)).toBeGreaterThanOrEqual(3)
            }
            expect(ratio(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(4.5)
            expect(ratio(colors.onAccent, colors.hover)).toBeGreaterThanOrEqual(4.5)
            expect(colors.line).toBe(colors.accent)
            expect(colors.focus).toBe(colors.accent)
            for (const value of Object.values(colors)) expect(value).toMatch(/^#[0-9a-f]{6}$/)
        }
        expect(deriveAccentPalette(seed.toUpperCase())).toEqual(result)
    })
    it('uses the first qualifying candidate at a rounding boundary and the frozen 12% soft / 10% hover mixtures', () => {
        expect(deriveAccentPalette('#00ffff').light).toEqual({ accent: '#007878', hover: '#006c6c', onAccent: '#ffffff', soft: '#e0ffff', line: '#007878', focus: '#007878' })
        expect(ratio('#007a7a', '#e7edf6')).toBeLessThan(4.5)
        expect(deriveAccentPalette('#000000').light.soft).toBe('#e0e0e0')
        expect(deriveAccentPalette('#000000').dark.soft).toBe('#19202b')
        expect(deriveAccentPalette('#ffffff').dark.soft).toBe('#373e4a')
        expect(deriveAccentPalette('#ffff00').light.accent).toBe('#6e6e00')
    })
})
