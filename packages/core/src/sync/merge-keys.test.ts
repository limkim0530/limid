import type { ProviderSettings } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { mergeKeys, providerKeys, type ProviderKey } from './merge-keys'

const provider = (apiKey: string, id = 'p1', baseUrl = 'https://one.example/v1'): ProviderSettings => ({ id, name: id, protocol: 'openai-chat', dialect: 'standard', baseUrl, apiKey, defaultModelId: 'm', models: [] })
const keys = (apiKey: string, providerId = 'p1', baseUrl = 'https://one.example/v1'): ProviderKey[] => apiKey === '' ? [] : [{ providerId, baseUrl, apiKey }]
const sameAddress = (left: string, right: string): boolean => left.replace(/\/$/, '') === right.replace(/\/$/, '')

describe('mergeKeys', () => {
    it.each([
        // case, last common, this device, cloud, result
        ['nothing changed', 'old', 'old', 'old', 'old'],
        ['changed here', 'old', 'mine', 'old', 'mine'],
        ['changed in the cloud', 'old', 'old', 'theirs', 'theirs'],
        ['changed on both sides', 'old', 'mine', 'theirs', 'theirs'],
        ['different at the first sync', '', 'mine', 'theirs', 'theirs'],
        ['only here at the first sync', '', 'mine', '', 'mine'],
        ['missing here at the first sync', '', '', 'theirs', 'theirs'],
        ['cleared here', 'old', '', 'old', ''],
        ['cleared in the cloud', 'old', 'old', '', ''],
        ['cleared here and changed in the cloud', 'old', '', 'theirs', 'theirs'],
        ['changed here and cleared in the cloud', 'old', 'mine', '', 'mine'],
        ['cleared on both sides', 'old', '', '', ''],
    ])('%s', (_case, synced, mine, cloud, result) => {
        const own = [provider(mine)]
        expect(mergeKeys({ current: own, merged: own, synced: keys(synced), cloud: keys(cloud), sameAddress })[0]?.apiKey).toBe(result)
    })

    it('restores the key with a provider that comes back after a reset', () => {
        expect(mergeKeys({ current: [], merged: [provider('')], synced: keys('old'), cloud: keys('old'), sameAddress })[0]?.apiKey).toBe('old')
    })

    it('uses a key at the address it was entered for only', () => {
        const moved = provider('', 'p1', 'https://two.example/v1')
        const merge = (cloud: ProviderKey[]) => mergeKeys({ current: [provider('old')], merged: [moved], synced: keys('old'), cloud, sameAddress })[0]?.apiKey
        expect(merge(keys('old'))).toBe('')
        expect(merge(keys('new', 'p1', 'https://two.example/v1/'))).toBe('new')
        expect(merge(keys('other', 'p2', 'https://two.example/v1'))).toBe('')
    })

    it('decides for every provider on its own', () => {
        const own = [provider('mine-1'), provider('old-2', 'p2')]
        expect(mergeKeys({ current: own, merged: [...own, provider('', 'p3')], synced: [...keys('old-1'), ...keys('old-2', 'p2')], cloud: [...keys('old-1'), ...keys('new-2', 'p2'), ...keys('new-3', 'p3')], sameAddress })
            .map(({ apiKey }) => apiKey)).toEqual(['mine-1', 'new-2', 'new-3'])
    })
})

it('lists the keys in the same order on every device, without empty ones', () => {
    expect(providerKeys([provider('b', 'p2'), provider('', 'p3'), provider('a')]).map(({ providerId, apiKey }) => [providerId, apiKey])).toEqual([['p1', 'a'], ['p2', 'b']])
})
