import { describe, expect, it } from 'vitest'
import { hexToHsv, hsvToHex, parseHexColor } from './color-space'

describe('color picker values', () => {
    it.each(['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#2563eb', '#c81e2e', '#0a0b0c', '#808080', '#fefdfc', '#010203'])('returns %s unchanged after a round trip', (color) => {
        expect(hsvToHex(hexToHsv(color))).toBe(color)
    })
    it('reads the three picker values', () => {
        expect(hexToHsv('#ff0000')).toEqual({ h: 0, s: 1, v: 1 })
        expect(hexToHsv('#00ff00')).toEqual({ h: 120, s: 1, v: 1 })
        expect(hexToHsv('#000080')).toEqual({ h: 240, s: 1, v: 128 / 255 })
        expect(hsvToHex({ h: 359.9, s: 1, v: 1 })).toBe('#ff0000')
    })
    it('keeps the previous hue of a grey and the previous saturation of black', () => {
        const previous = { h: 210, s: .8, v: .5 }
        expect(hexToHsv('#808080', previous)).toEqual({ h: 210, s: 0, v: 128 / 255 })
        expect(hexToHsv('#000000', previous)).toEqual({ h: 210, s: .8, v: 0 })
        expect(hexToHsv('#ff0000', previous)).toEqual({ h: 0, s: 1, v: 1 })
    })
    it('reads long and short color codes and nothing else', () => {
        for (const [text, color] of [['#ABCDEF', '#abcdef'], [' abcdef ', '#abcdef'], ['#0aF', '#00aaff'], ['0af', '#00aaff']]) expect(parseHexColor(text!)).toBe(color)
        for (const text of ['', '#', '#ab', '#abcd', '#abcde', '#abcdefa', '#ggg', 'red', '##abc', '#１２３']) expect(parseHexColor(text)).toBeUndefined()
    })
})
