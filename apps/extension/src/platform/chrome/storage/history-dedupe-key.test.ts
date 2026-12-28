import { webcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { historyDedupeKey, sameHistoryIdentity, type DedupeKeyParts, type DigestLike } from './history-dedupe-key'

const digest: DigestLike = (algorithm, data) => webcrypto.subtle.digest(algorithm, data)
const a: DedupeKeyParts = { actionId: 'a\0auto', sourceLanguage: 'en', targetLanguage: 'zh-Hans', text: 'passage' }
const b: DedupeKeyParts = { actionId: 'a', sourceLanguage: 'auto', targetLanguage: 'en', text: 'zh-Hans\0passage' }

describe('history identity keys', () => {
    it('assigns the frozen distinct digests to legal NUL identities', async () => {
        expect(await historyDedupeKey(a, digest)).toBe('795e2f1f286c8a55d8080a581f4f32e1c1ca3c3187e54c7e3e174c76179d4879')
        expect(await historyDedupeKey(b, digest)).toBe('da303bc40f8ea832a1349d03341d10b5fad238252ae32b0a1d52dc77673026bd')
        expect(sameHistoryIdentity(a, b)).toBe(false)
    })

    it('hashes the exact compact JSON UTF-8 bytes, including controls, escapes, Unicode and lone surrogates', async () => {
        const input = { actionId: 'a"\0\\', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', text: ' 汉😀\ud800 / \udc00 \n' }
        const expected = '["limid.history-key",2,"a\\"\\u0000\\\\","auto","zh-Hans"," 汉😀\\ud800 / \\udc00 \\n"]'
        let calls = 0
        const capturing: DigestLike = (algorithm, data) => {
            calls += 1
            expect(algorithm).toBe('SHA-256')
            expect([...data]).toEqual([...Buffer.from(expected, 'utf8')])
            return digest(algorithm, data)
        }
        expect(await historyDedupeKey(input, capturing)).toMatch(/^[0-9a-f]{64}$/)
        expect(calls).toBe(1)
    })

    it.each(['actionId', 'sourceLanguage', 'targetLanguage', 'text'] as const)('compares raw %s before treating entries as identical', async (field) => {
        const other = { ...a, [field]: a[field] + ' ' }
        expect(sameHistoryIdentity(a, other)).toBe(false)
        expect(await historyDedupeKey(a, digest)).not.toBe(await historyDedupeKey(other, digest))
    })

    it.each([[' word', 'word'], ['word\0', 'word'], ['Word', 'word'], ['é', 'e\u0301'], ['\ud800', '\ud801'], ['\ud800', '�']])('preserves distinct raw text %j and %j', async (left, right) => {
        const first = { ...a, text: left }
        const second = { ...a, text: right }
        expect(sameHistoryIdentity(first, second)).toBe(false)
        expect(await historyDedupeKey(first, digest)).not.toBe(await historyDedupeKey(second, digest))
    })

    it('excludes result and presentation metadata from identity and keys', async () => {
        const first = { ...a, providerId: 'one', modelId: 'first', result: 'old', favorite: true, updatedAt: 1, usage: { outputTokens: 2 }, resultTruncated: true, surface: 'workbench', actionName: 'old' }
        const second = { ...a, providerId: 'two', modelId: 'second', result: 'new', favorite: false, updatedAt: 2, surface: 'quick', actionName: 'new' }
        expect(sameHistoryIdentity(first, second)).toBe(true)
        expect(await historyDedupeKey(first, digest)).toEqual(await historyDedupeKey(second, digest))
    })
})
