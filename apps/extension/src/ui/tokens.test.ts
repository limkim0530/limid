import { readFileSync } from 'node:fs'
import { CARD_OPACITY_MIN, DEFAULT_CARD_OPACITY } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { deriveAccentPalette } from '../features/appearance/accent-colors'
import { readableTint } from '../features/appearance/background-tint'
import { DEFAULT_ACCENT_COLORS, matchedTint } from '../features/appearance/theme-presets'

type Color = readonly [number, number, number]
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const tokens = read('./tokens.css'), palette = read('./palette.css'), card = read('./card.css'), quick = read('../features/quick-translation/quick-translation.css'), surfaceCss = read('../features/translation/surface.css'), sidepanelCss = read('../../entrypoints/sidepanel/sidepanel.css'), optionsCss = read('../../entrypoints/options/options.css')
const WHITE: Color = [255, 255, 255], BLACK: Color = [0, 0, 0]

function values(css: string, name: string): string[] {
    return [...css.matchAll(new RegExp(`${name}: ([^;]+);`, 'g'))].map(match => match[1]!)
}
const hex = (value: string): Color => [1, 3, 5].map(at => Number.parseInt(value.slice(at, at + 2), 16)) as unknown as Color
function rgba(value: string): { color: Color; alpha: number } {
    const [red, green, blue, alpha] = value.match(/[\d.]+/g)!.map(Number)
    return { color: [red!, green!, blue!], alpha: alpha! }
}
const over = (top: Color, alpha: number, under: Color): Color => top.map((value, at) => value * alpha + under[at]! * (1 - alpha)) as unknown as Color
function contrast(first: Color, second: Color): number {
    const [light, dark] = [first, second].map(color => {
        const [red, green, blue] = color.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        return .2126 * red! + .7152 * green! + .0722 * blue!
    }).sort((a, b) => b - a)
    return (light! + .05) / (dark! + .05)
}

// Every dark colour is written twice: for the chosen dark theme and for the system one.
function themed(css: string, name: string, theme: 'light' | 'dark'): string {
    const found = values(css, name)
    expect(found[1]).toBe(found[2])
    return found[theme === 'light' ? 0 : 1]!
}

describe.each([['light', 'white'], ['light', 'black'], ['dark', 'white'], ['dark', 'black']] as const)('%s frosted card over a %s page', (theme, page) => {
    const glass = rgba(themed(tokens, '--ui-glass-float', theme)), subtle = rgba(themed(card, '--ai-glass-subtle', theme))
    const muted = hex(themed(palette, '--ai-muted', theme)), accent = hex(themed(palette, '--ai-accent', theme)), strong = hex(themed(palette, '--ai-accent-hover', theme)), foreground = hex(themed(palette, '--ai-fg', theme))
    const surface = over(glass.color, glass.alpha, page === 'white' ? WHITE : BLACK), inset = over(subtle.color, subtle.alpha, surface)

    it('keeps secondary and accent text readable on the card and on the inset source and examples', () => {
        for (const [text, background] of [[muted, surface], [muted, inset], [strong, surface], [strong, inset]] as const) expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5)
    })

    it('keeps the action chip readable at rest, under the pointer and pressed', () => {
        const states = [...quick.matchAll(/\.ai-card__picker(?::not\(:disabled\):(?:hover|active))? \{[^}]*var\(--ai-accent\) (\d+)%, transparent\); color: (?:color-mix\(in srgb, )?var\(--ai-accent-hover\)(?: (\d+)%, var\(--ai-fg\)\))?;/g)]
            .map(match => ({ tint: Number(match[1]) / 100, share: Number(match[2] ?? 100) / 100 }))
        expect(states).toHaveLength(3)
        for (const { tint, share } of states) expect(contrast(over(strong, share, foreground), over(accent, tint, surface))).toBeGreaterThanOrEqual(4.5)
    })
})

describe.each(['light', 'dark'] as const)('%s button colors', (theme) => {
    const color = (name: string): Color => hex(themed(palette, name, theme))
    // The word card and the cards are translucent, so the page behind them counts as well.
    const glass = rgba(themed(tokens, '--ui-glass-float', theme)), surfaces = [color('--ai-bg'), ...[WHITE, BLACK].map(page => over(glass.color, glass.alpha, page))]
    const share = (name: string): number => Number(/^color-mix\(in srgb, var\(--ai-[a-z]+\) ([\d.]+)%, (?:transparent|var\(--ai-bg\))\)$/.exec(themed(palette, name, theme))![1]) / 100

    it('keeps deleting and stopping readable at rest and under the pointer', () => {
        for (const surface of surfaces) for (const alpha of [0, share('--ai-danger-hover')]) expect(contrast(color('--ai-danger'), over(color('--ai-danger'), alpha, surface))).toBeGreaterThanOrEqual(4.5)
    })

    it('keeps accent text readable without a background, under the pointer and on the soft accent', () => {
        for (const surface of surfaces) for (const alpha of [0, share('--ai-link-hover')]) expect(contrast(color('--ai-accent-hover'), over(color('--ai-accent'), alpha, surface))).toBeGreaterThanOrEqual(4.5)
        for (const background of [color('--ai-accent-soft'), ...['--ai-soft-hover', '--ai-soft-active'].map(name => over(color('--ai-accent'), share(name), color('--ai-bg')))]) expect(contrast(color('--ai-accent-hover'), background)).toBeGreaterThanOrEqual(4.5)
        // A switch that is on has the plain accent at rest and the stronger one under the pointer.
        expect(contrast(color('--ai-accent'), color('--ai-accent-soft'))).toBeGreaterThanOrEqual(4.5)
    })
})

it('writes both dark palettes the same, name by name', () => {
    const blocks = [...palette.matchAll(/\{\s*--ai-scheme: dark;([^}]*)\}/g)].map(match => match[1]!.trim().split(/;\s*/))
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toEqual(blocks[1])
})

it('lets every floating background reach under its translucent border', () => {
    for (const path of ['./card.css', '../features/selection/trigger.css', '../features/word-hover/word-hover.css', '../features/quick-translation/card-sizing.css', '../features/region-capture/region-capture.css']) expect(read(path)).not.toContain('padding-box')
})

it('lets both themes show the same share of the page', () => {
    expect(rgba(themed(tokens, '--ui-glass-float', 'light')).alpha).toBe(rgba(themed(tokens, '--ui-glass-float', 'dark')).alpha)
})

it.each(['light', 'dark'] as const)('keeps the main text of a %s card readable at the lowest opacity the settings offer', (theme) => {
    const { color } = rgba(themed(tokens, '--ui-glass-float', theme)), text = hex(themed(palette, '--ai-fg', theme))
    for (const page of [WHITE, BLACK]) expect(contrast(text, over(color, CARD_OPACITY_MIN / 100, page))).toBeGreaterThanOrEqual(4.5)
    expect(rgba(themed(tokens, '--ui-glass-float', theme)).alpha * 100).toBe(DEFAULT_CARD_OPACITY)
})

it.each(['light', 'dark'] as const)('keeps the %s scrollbar visible on pages and on cards over any web page', (theme) => {
    const color = (name: string): Color => hex(themed(palette, name, theme)), glass = rgba(themed(tokens, '--ui-glass-float', theme))
    const share = Number(/^color-mix\(in srgb, var\(--ai-muted\) ([\d.]+)%, transparent\) transparent$/.exec(values(tokens, '--ui-scrollbar')[0]!)![1]) / 100
    const canvas = ['--canvas-top', '--canvas-bottom'].map(name => hex(values(surfaceCss, name)[theme === 'light' ? 0 : 1]!))
    for (const surface of [color('--ai-bg'), color('--ai-inset'), ...canvas, ...[WHITE, BLACK].map(page => over(glass.color, glass.alpha, page))]) expect(contrast(over(color('--ai-muted'), share, surface), surface)).toBeGreaterThanOrEqual(3)
})

it('gives the light card no colour of its own', () => {
    for (const { color } of [rgba(themed(tokens, '--ui-glass-float', 'light')), rgba(themed(card, '--ai-glass-subtle', 'light'))]) expect(new Set(color).size).toBe(1)
})

/** The page background of `surface.css` as numbers: the canvas gradient, then each glow from back to front. */
function readBackground(background: string, color: (name: string) => Color) {
    const stops = [...background.slice(background.indexOf('linear-gradient(')).matchAll(/var\((--[\w-]+)\) ([\d.]+)(px|%)/g)].map(([, name, at, unit]) => ({ color: color(name!), at: Number(at), relative: unit === '%' }))
    const glows = [...background.matchAll(/radial-gradient\((?:ellipse )?([\d.]+)(px|%) ([\d.]+)(px|%) at ([\d.]+)% ([\d.]+)(px|%), color-mix\(in srgb, var\((--[\w-]+)\) ([\d.]+)%, transparent\), transparent ([\d.]+)%\)/g)]
        .map(([, radiusX, unitX, radiusY, unitR, centerX, centerY, unitY, name, alpha, fade]) => ({
            color: color(name!), alpha: Number(alpha) / 100, fade: Number(fade) / 100, radiusY: (height: number) => Number(radiusY) * (unitR === '%' ? height / 100 : 1), centerX: Number(centerX) / 100,
            radiusX: (width: number) => Number(radiusX) * (unitX === '%' ? width / 100 : 1), centerY: (height: number) => Number(centerY) * (unitY === '%' ? height / 100 : 1),
        })).reverse()
    expect(stops.length).toBeGreaterThanOrEqual(2)
    expect(glows.length).toBe(background.split('radial-gradient(').length - 1)
    return (width: number, height: number, x: number, y: number): Color => {
        const at = (stop: typeof stops[number]): number => stop.relative ? stop.at * height / 100 : stop.at
        const next = stops.find(stop => at(stop) >= y) ?? stops.at(-1)!, previous = stops[Math.max(0, stops.indexOf(next) - 1)]!
        const canvas = next === previous ? next.color : over(next.color, Math.min(1, (y - at(previous)) / (at(next) - at(previous))), previous.color)
        return glows.reduce((page, glow) => over(glow.color, glow.alpha * Math.max(0, 1 - Math.hypot((x - glow.centerX * width) / glow.radiusX(width), (y - glow.centerY(height)) / glow.radiusY(height)) / glow.fade), page), canvas)
    }
}
/** The place on the whole page where the text is hardest to read, on narrow and wide pages. */
function worstPoint(paint: ReturnType<typeof readBackground>, height: number, text: Color): Color {
    const points = [320, 480, 1100, 1600].flatMap(width => Array.from({ length: 21 * 21 }, (_, index) => paint(width, height, width * (index % 21) / 20, height * Math.floor(index / 21) / 20)))
    return points.reduce((worst, point) => contrast(text, point) < contrast(text, worst) ? point : worst)
}

describe('extension page frosted mist canvas and surfaces', () => {
    const surfaceDarkTokens = [
        '--bg', '--eyebrow',
        '--md-code-bg', '--md-pre-bg', '--md-pre-border', '--md-th-bg',
        '--ui-glass-surface', '--ui-glass-sidebar', '--ui-glass-topbar',
        '--ui-glass-border', '--ui-glass-divider', '--ui-glass-subtle', '--tint', '--canvas-top', '--canvas-bottom', '--mist-top', '--mist-middle', '--ui-ambient-bg', '--ui-glass-seamless',
    ] as const

    it('keeps the explicit dark block and prefers-color-scheme dark block identical in surface.css', () => {
        for (const name of surfaceDarkTokens) {
            const found = values(surfaceCss, name)
            expect(found.length, name).toBeGreaterThanOrEqual(3)
            expect(found[1], name).toBe(found[2])
        }
        // The same holds for the variables a custom accent or tint replaces.
        for (const name of ['--tint', '--canvas-top', '--canvas-bottom', '--mist-top', '--mist-middle']) {
            const found = values(surfaceCss, name)
            expect(found, name).toHaveLength(6)
            expect(found[4], name).toBe(found[5])
        }
    })

    const sources = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#808080', '#7c3aed']
    const customs = sources.flatMap(accent => [undefined, ...sources].map(tint => [accent, tint] as const))
    const cases = [[null, undefined], ...sources.map(tint => [null, tint] as const), ...customs] as readonly (readonly [string | null, string | undefined])[]
    it.each(['light', 'dark'] as const)('keeps muted text readable everywhere on the %s page and its frosted surfaces for every accent and tint', (theme) => {
        const surface = hex(themed(palette, '--ai-bg', theme)), muted = hex(themed(palette, '--ai-muted', theme))
        const glass = (['--ui-glass-topbar', '--ui-glass-sidebar', '--ui-glass-surface'] as const).map(name => rgba(themed(surfaceCss, name, theme)))
        const subtle = rgba(themed(surfaceCss, '--ui-glass-subtle', theme))
        for (const background of [hex(themed(surfaceCss, '--bg', theme)), over(subtle.color, subtle.alpha, surface)]) expect(contrast(muted, background)).toBeGreaterThanOrEqual(4.5)
        for (const [accentColor, backgroundTint] of cases) {
            const custom = accentColor !== null || backgroundTint !== undefined
            const accent = hex((accentColor === null ? DEFAULT_ACCENT_COLORS : deriveAccentPalette(accentColor))[theme].accent)
            const tint = hex(custom ? readableTint(theme, backgroundTint ?? matchedTint(accentColor), accentColor) : values(surfaceCss, '--tint')[theme === 'light' ? 0 : 1]!)
            const color = (name: string): Color => {
                if (name === '--accent') return accent
                if (name === '--surface') return surface
                if (name === '--tint' || name === '--tint-soft' && custom) return tint
                // Each variable is written for light, chosen dark and system dark, then once more for a custom tint; the last mist color is light only.
                const found = values(surfaceCss, name), light = found.length === 2 ? [0, 1] : [0, 3]
                const value = found[(theme === 'light' ? light : [1, 4])[custom ? 1 : 0]!]!
                const mixed = /^color-mix\(in srgb, var\(--tint\) ([\d.]+)%, (#[\da-f]{6})\)$/.exec(value)
                return mixed ? over(tint, Number(mixed[1]) / 100, hex(mixed[2]!)) : hex(value)
            }
            for (const [name, height] of [['--ui-ambient-bg', 640], ['--ui-ambient-bg', 900], ['--ui-glass-seamless', 560], ['--ui-glass-seamless', 1060]] as const) {
                const page = worstPoint(readBackground(themed(surfaceCss, name, theme), color), height, muted), label = [name, accentColor, backgroundTint].join(' ')
                for (const background of [page, ...glass.map(layer => over(layer.color, layer.alpha, page)), over(surface, .42, page)]) expect(contrast(muted, background), label).toBeGreaterThanOrEqual(4.5)
            }
        }
    })

    it('shows the default accent and both sample surfaces of the theme color field in the real palette', () => {
        for (const theme of ['light', 'dark'] as const) {
            expect(DEFAULT_ACCENT_COLORS[theme]).toEqual({ accent: themed(palette, '--ai-accent', theme), onAccent: themed(palette, '--ai-on-accent', theme) })
            const at = theme === 'light' ? 0 : 1
            expect([values(optionsCss, '--sample-surface')[at], values(optionsCss, '--sample-line')[at], values(optionsCss, '--sample-muted')[at]]).toEqual([themed(palette, '--ai-bg', theme), themed(palette, '--ai-border', theme), themed(palette, '--ai-muted', theme)])
        }
        expect(matchedTint(null)).toBe(values(surfaceCss, '--tint')[0])
    })

    it('spreads --ui-glass-seamless over the whole height, so a tall panel neither turns plain halfway nor clips into a sharp step', () => {
        for (const theme of ['light', 'dark'] as const) {
            const seamless = themed(surfaceCss, '--ui-glass-seamless', theme)
            const linear = seamless.slice(seamless.indexOf('linear-gradient('))
            const stops = [...linear.matchAll(/(\d+(?:\.\d+)?)(px|%)/g)]
            expect(stops.length, theme).toBeGreaterThanOrEqual(2)
            expect(stops.every(match => match[2] === '%'), `${theme}: ${linear}`).toBe(true)
            const positions = stops.map(match => Number(match[1]))
            for (let index = 1; index < positions.length; index++) {
                expect(positions[index], `${theme}: ${linear}`).toBeGreaterThan(positions[index - 1]!)
            }
            expect([positions[0], positions.at(-1)], `${theme}: ${linear}`).toEqual([0, 100])
            const radialCenters = [...seamless.matchAll(/radial-gradient\(ellipse [\d.]+% [\d.]+(px|%) at [\d.]+% [\d.]+(px|%)/g)]
            expect(radialCenters.length, theme).toBeGreaterThanOrEqual(1)
            expect(radialCenters.every(match => match[1] === '%' && match[2] === '%'), `${theme}: ${seamless}`).toBe(true)
        }
    })

    it('forbids padding-box and -webkit-backdrop-filter in sidepanel.css and options.css', () => {
        for (const css of [sidepanelCss, optionsCss]) {
            expect(css).not.toContain('padding-box')
            expect(css).not.toContain('-webkit-backdrop-filter')
        }
        const ocrDialogRule = /\.ocr-reader\s*\{[^}]*\}/.exec(sidepanelCss)?.[0] ?? ''
        expect(ocrDialogRule).not.toContain('backdrop-filter')
    })
})
