import { describe, expect, it } from 'vitest'
import { hexToHsv } from '../../ui/color-space'
import { applyBackgroundTint, readableTint } from './background-tint'
import { matchedTint, THEME_PRESETS } from './theme-presets'

describe('matched background tint', () => {
    it('uses the pair of each preset, and the default pair for the default accent written out', () => {
        for (const { accent, tint } of THEME_PRESETS) expect(matchedTint(accent)).toBe(tint)
        expect(matchedTint('#2563eb')).toBe(matchedTint(null))
        expect(new Set(THEME_PRESETS.map(preset => preset.accent)).size).toBe(THEME_PRESETS.length)
    })
    it.each(['#ff0505', '#0066ff', '#00ff00', '#123456'])('gives %s a pale color one step further on the color wheel', (accent) => {
        const { h, s, v } = hexToHsv(matchedTint(accent))
        expect((h - hexToHsv(accent).h + 360) % 360).toBeCloseTo(30, 0)
        expect(s).toBeLessThanOrEqual(.47)
        expect(v).toBeGreaterThan(.98)
    })
    it.each(['#000000', '#808080', '#ffffff'])('gives the grey %s no color of its own', (accent) => {
        expect(hexToHsv(matchedTint(accent)).s).toBe(0)
    })
})

describe('background tint on the page', () => {
    it('leaves the default page without any tint value', () => {
        const root = document.createElement('div')
        applyBackgroundTint(root, null, undefined)
        expect(root.outerHTML).toBe('<div></div>')
    })
    it('follows the accent, then the chosen tint, and clears everything for the default', () => {
        const root = document.createElement('div')
        const state = () => [root.dataset.tint, root.style.getPropertyValue('--ui-tint-light'), root.style.getPropertyValue('--ui-tint-dark')]
        applyBackgroundTint(root, '#0f766e', undefined)
        expect(state()).toEqual(['custom', '#7dd3fc', '#7dd3fc'])
        applyBackgroundTint(root, '#0f766e', '#f9a8d4')
        expect(state()).toEqual(['custom', readableTint('light', '#f9a8d4', '#0f766e'), '#f9a8d4'])
        applyBackgroundTint(root, null, '#bae6fd')
        expect(state()).toEqual(['custom', '#bae6fd', '#bae6fd'])
        applyBackgroundTint(root, null, undefined)
        expect(state()).toEqual([undefined, '', ''])
    })
    it('lightens a dark pick only as far as the light page needs and leaves the dark page as chosen', () => {
        const light = readableTint('light', '#000000', null)
        expect(hexToHsv(light).v).toBeGreaterThan(.7)
        expect(light).not.toBe('#ffffff')
        expect(readableTint('dark', '#000000', null)).toBe('#000000')
        expect(readableTint('light', '#ffffff', '#000000')).toBe('#ffffff')
    })
})
