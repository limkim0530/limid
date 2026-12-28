/** Hue in degrees, saturation and brightness from 0 to 1: the three values a color picker shows. */
export interface Hsv { readonly h: number; readonly s: number; readonly v: number }

export function hsvToHex({ h, s, v }: Hsv): string {
    return '#' + [5, 3, 1].map((offset) => {
        const at = (offset + h / 60) % 6
        return Math.round(255 * (v - v * s * Math.max(0, Math.min(at, 4 - at, 1)))).toString(16).padStart(2, '0')
    }).join('')
}

/** A grey has no hue and black has no saturation, so both keep the previous one and the handles do not jump. */
export function hexToHsv(color: string, previous?: Hsv): Hsv {
    const channel = (at: number): number => Number.parseInt(color.slice(at, at + 2), 16) / 255
    const red = channel(1), green = channel(3), blue = channel(5)
    const v = Math.max(red, green, blue), range = v - Math.min(red, green, blue)
    if (range === 0) return { h: previous?.h ?? 0, s: v === 0 ? previous?.s ?? 0 : 0, v }
    const sector = v === red ? ((green - blue) / range + 6) % 6 : v === green ? (blue - red) / range + 2 : (red - green) / range + 4
    return { h: sector * 60, s: range / v, v }
}

/** Accepts `#rgb` and `#rrggbb`, with or without `#`, and returns the lowercase long form. */
export function parseHexColor(text: string): string | undefined {
    const digits = text.trim().replace(/^#/, '').toLowerCase()
    if (/^[0-9a-f]{6}$/.test(digits)) return '#' + digits
    return /^[0-9a-f]{3}$/.test(digits) ? '#' + Array.from(digits, digit => digit + digit).join('') : undefined
}
