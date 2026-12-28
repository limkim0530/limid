import { isAccentColor } from './appearance-values'

export type Rgb = readonly [number, number, number]
export interface AccentColors { accent: string; hover: string; onAccent: string; soft: string; line: string; focus: string }
export interface AccentPalette { light: AccentColors; dark: AccentColors }

export const BLACK: Rgb = [0, 0, 0]
export const WHITE: Rgb = [255, 255, 255]
const BACKGROUNDS = {
    light: ['#ffffff', '#edf1f8', '#e7edf6', '#f6f7f9', '#f8fafc', '#f3f4f6', '#f1f4f9'],
    dark: ['#141a23', '#1c2431', '#18202c', '#111827', '#1f2937', '#374151', '#161a24', '#1f2533', '#10131a'],
} as const

export function rgb(hex: string): Rgb {
    return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)]
}
export function hex(color: Rgb): string {
    return '#' + color.map((channel) => channel.toString(16).padStart(2, '0')).join('')
}
export function mix(from: Rgb, to: Rgb, weight: number): Rgb {
    const channel = (index: 0 | 1 | 2): number => Math.round((1 - weight) * from[index] + weight * to[index])
    return [channel(0), channel(1), channel(2)]
}
function luminance(color: Rgb): number {
    const channel = (value: number): number => {
        const n = value / 255
        return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2])
}
export function contrast(a: Rgb, b: Rgb): number {
    const x = luminance(a), y = luminance(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Both themes are computed once; CSS selects the active group without a media listener. */
export function deriveAccentPalette(color: string): AccentPalette {
    if (!isAccentColor(color)) throw new RangeError('Expected a six-digit RGB color.')
    const source = rgb(color)
    const derive = (theme: keyof typeof BACKGROUNDS): AccentColors => {
        const endpoint = theme === 'light' ? BLACK : WHITE
        const soft = mix(theme === 'light' ? WHITE : rgb('#1c2431'), source, 0.12)
        const backgrounds = [...BACKGROUNDS[theme].map(rgb), soft]
        // Exactly 101 possible candidates, including the endpoint. Compare unrounded ratios.
        for (let step = 0; step <= 100; step += 1) {
            const accent = mix(source, endpoint, step / 100)
            const hover = mix(accent, endpoint, 0.1)
            if (backgrounds.some((background) => contrast(accent, background) < 4.5 || contrast(hover, background) < 4.5)) continue
            const blackRatio = Math.min(contrast(BLACK, accent), contrast(BLACK, hover))
            const whiteRatio = Math.min(contrast(WHITE, accent), contrast(WHITE, hover))
            if (Math.max(blackRatio, whiteRatio) < 4.5) continue
            const value = hex(accent)
            return { accent: value, hover: hex(hover), onAccent: hex(blackRatio >= whiteRatio ? BLACK : WHITE), soft: hex(soft), line: value, focus: value }
        }
        throw new RangeError('No readable accent color.')
    }
    return { light: derive('light'), dark: derive('dark') }
}
