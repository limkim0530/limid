import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_APPEARANCE } from './appearance-values'
import { createSavedAppearance } from './saved-appearance'

const custom = { theme: 'dark', language: 'zh-CN', fontSize: 'large', density: 'compact', accentColor: '#aa00ff' } as const
function memory(initial?: string) {
    const values = new Map<string, string>(initial === undefined ? [] : [['appearance', initial]])
    return { values, storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } } }
}

describe('saved look for the first paint', () => {
    it('returns what was written and nothing before that', () => {
        const { storage } = memory(), saved = createSavedAppearance(() => storage)
        expect(saved.read()).toBeUndefined()
        for (const value of [custom, { ...custom, backgroundTint: '#f9a8d4' }, { ...custom, cardOpacity: 76 }, DEFAULT_UI_APPEARANCE]) { saved.write(value); expect(saved.read()).toEqual(value) }
    })

    it('stores only the look fields, and no tint when it is matched automatically', () => {
        const { values, storage } = memory()
        createSavedAppearance(() => storage).write({ ...custom, apiKey: 'synthetic' } as typeof custom)
        expect(JSON.parse(values.get('appearance')!)).toEqual(custom)
    })

    it.each([
        '', '{', 'null', '[]', '"dark"', '{}',
        JSON.stringify({ ...custom, theme: 'blue' }), JSON.stringify({ ...custom, language: 'zh-TW' }), JSON.stringify({ ...custom, language: undefined }),
        JSON.stringify({ ...custom, fontSize: 'huge' }), JSON.stringify({ ...custom, density: 1 }), JSON.stringify({ ...custom, accentColor: 'red' }),
        JSON.stringify({ ...custom, cardOpacity: 101 }), JSON.stringify({ ...custom, backgroundTint: 'red' }), JSON.stringify({ ...custom, backgroundTint: null }),
    ])('ignores the whole copy when it is not a current value: %s', raw => {
        expect(createSavedAppearance(() => memory(raw).storage).read()).toBeUndefined()
    })

    it('stays quiet when storage is blocked or full', () => {
        const blocked = createSavedAppearance(() => { throw new DOMException('Denied', 'SecurityError') })
        expect(blocked.read()).toBeUndefined()
        expect(() => blocked.write(custom)).not.toThrow()
        const setItem = vi.fn(() => { throw new DOMException('Full', 'QuotaExceededError') })
        expect(() => createSavedAppearance(() => ({ getItem: () => null, setItem })).write(custom)).not.toThrow()
        expect(setItem).toHaveBeenCalledOnce()
    })
})
