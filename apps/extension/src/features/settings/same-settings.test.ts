import { DEFAULT_SETTINGS } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { sameSettings } from './same-settings'

describe('sameSettings', () => {
    it('treats a copy, another key order and an undefined field as the same settings', () => {
        expect(sameSettings(DEFAULT_SETTINGS, structuredClone(DEFAULT_SETTINGS))).toBe(true)
        expect(sameSettings({ a: 1, b: { c: null } }, { b: { c: null }, a: 1 })).toBe(true)
        expect(sameSettings({ pattern: 'example.com', theme: undefined }, { pattern: 'example.com' })).toBe(true)
        expect(sameSettings({ limit: Number.NaN }, { limit: Number.NaN })).toBe(true)
    })

    it('sees changed values, added or removed fields and list changes', () => {
        const base = DEFAULT_SETTINGS
        expect(sameSettings(base, { ...base, appearance: { ...base.appearance, theme: 'dark' } })).toBe(false)
        expect(sameSettings(base, { ...base, actions: base.actions.slice(1) })).toBe(false)
        expect(sameSettings(base, { ...base, actions: [...base.actions].reverse() })).toBe(false)
        expect(sameSettings({ pattern: 'example.com' }, { pattern: 'example.com', autoOpen: false })).toBe(false)
        expect(sameSettings({ value: null }, {})).toBe(false)
        expect(sameSettings({ value: [] }, { value: {} })).toBe(false)
        expect(sameSettings({ value: '1' }, { value: 1 })).toBe(false)
    })
})
