import { THEMES } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { applyTheme, isTheme } from './apply-theme'

describe('applyTheme', () => {
    it('mirrors the contracts theme list', () => {
        for (const theme of THEMES) expect(isTheme(theme)).toBe(true)
        for (const bad of ['auto', 'Dark', '', undefined, null, 1, {}]) expect(isTheme(bad)).toBe(false)
    })

    it('writes light and dark as data-theme and clears it for system', () => {
        const element = document.createElement('div')
        applyTheme(element, 'dark')
        expect(element.getAttribute('data-theme')).toBe('dark')
        applyTheme(element, 'light')
        expect(element.getAttribute('data-theme')).toBe('light')
        applyTheme(element, 'system')
        expect(element.hasAttribute('data-theme')).toBe(false)
        applyTheme(element, 'system')
        expect(element.hasAttribute('data-theme')).toBe(false)
    })
})
