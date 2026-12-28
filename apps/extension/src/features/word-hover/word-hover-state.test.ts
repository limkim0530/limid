import { describe, expect, it } from 'vitest'
import { createWordPreviewCache } from './word-hover-state'
describe('per-result preview LRU', () => {
    it('evicts at 64 entries, makes a hit recent, and counts safe keys/values toward the second budget', () => {
        const cache = createWordPreviewCache()
        for (let index = 0; index < 64; index++) cache.set(String(index), { kind: 'failed', reason: 'unavailable' })
        expect(cache.get('0')).toBeDefined(); cache.set('64', { kind: 'failed', reason: 'busy' })
        expect(cache.get('1')).toBeUndefined(); expect(cache.get('0')).toBeDefined(); expect(cache.size).toBe(64)
        const small = createWordPreviewCache({ entries: 64, units: 20 })
        small.set('abcdefghij', { kind: 'failed', reason: 'unavailable' }); expect(small.size).toBe(0)
        small.set('a', { kind: 'failed', reason: 'busy' }); small.set('b', { kind: 'failed', reason: 'busy' }); small.set('a', { kind: 'failed', reason: 'unavailable' })
        expect(small.units).toBe(17); small.clear(); expect(small.units).toBe(0); expect(small.size).toBe(0)
    })
})
