import { describe, expect, it } from 'vitest'
import { applyAppearance } from './apply-appearance'

describe('appearance owns only its attributes and twelve color variables', () => {
    it('sets the opacity of the cards and leaves the default to the style sheet', () => {
        const host = document.createElement('div'), look = { fontSize: 'default', density: 'comfortable', accentColor: null } as const
        applyAppearance(host, { ...look, cardOpacity: 70 })
        expect(host.style.getPropertyValue('--ui-card-opacity')).toBe('70%')
        applyAppearance(host, look)
        expect(host.style.length).toBe(0)
    })

    it('replaces A with B and clears every custom variable on null without touching other owners', () => {
        const host = document.createElement('div')
        host.lang = 'zh-CN'
        host.dataset.theme = 'dark'
        host.dataset.layout = 'compact'
        host.dataset.dragging = ''
        host.style.setProperty('--limid-x', '120px')
        host.style.setProperty('--limid-y', '160px')
        host.style.opacity = '0.8'
        const originalStyleLength = host.style.length
        const originalAttrs = { lang: host.lang, theme: host.dataset.theme, layout: host.dataset.layout, dragging: host.dataset.dragging }
        for (let repeat = 0; repeat < 3; repeat += 1) {
            applyAppearance(host, { fontSize: 'large', density: 'compact', accentColor: '#ffff00' })
            expect(host.dataset.accent).toBe('custom')
            expect(host.style.length).toBe(originalStyleLength + 12)
            expect(host.style.getPropertyValue('--ui-accent-light-accent')).toBe('#6e6e00')
            expect(host.style.getPropertyValue('--ui-accent-dark-accent')).toBe('#ffff00')
            applyAppearance(host, { fontSize: 'default', density: 'comfortable', accentColor: '#000000' })
            expect(host.style.getPropertyValue('--ui-accent-light-accent')).toBe('#000000')
            expect(host.style.getPropertyValue('--ui-accent-dark-accent')).toBe('#adadad')
            applyAppearance(host, { fontSize: 'default', density: 'comfortable', accentColor: null })
            expect(host.dataset.accent).toBeUndefined()
            expect(host.style.length).toBe(originalStyleLength)
            for (const theme of ['light', 'dark']) for (const role of ['accent', 'hover', 'onAccent', 'soft', 'line', 'focus']) expect(host.style.getPropertyValue(`--ui-accent-${theme}-${role}`)).toBe('')
        }
        expect(host.dataset.fontSize).toBe('default')
        expect(host.dataset.density).toBe('comfortable')
        expect({ lang: host.lang, theme: host.dataset.theme, layout: host.dataset.layout, dragging: host.dataset.dragging }).toEqual(originalAttrs)
        expect(host.style.getPropertyValue('--limid-x')).toBe('120px')
        expect(host.style.getPropertyValue('--limid-y')).toBe('160px')
        expect(host.style.opacity).toBe('0.8')
    })
})
