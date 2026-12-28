import type { ProviderSettings } from '@limid/contracts'

/** An API key with the provider and the address it was entered for. */
export interface ProviderKey { providerId: string; baseUrl: string; apiKey: string }
type SameAddress = (left: string, right: string) => boolean

export const providerKeys = (providers: readonly ProviderSettings[]): ProviderKey[] => providers
    .flatMap(({ id, baseUrl, apiKey }) => apiKey === '' ? [] : [{ providerId: id, baseUrl, apiKey }])
    .sort((left, right) => left.providerId < right.providerId ? -1 : 1)

/**
 * Puts the keys of both sides into the merged providers. `current` are the providers of this device before the merge,
 * `synced` the keys both sides had after the last sync.
 */
export function mergeKeys({ current, merged, synced, cloud, sameAddress }: {
    current: readonly ProviderSettings[]; merged: readonly ProviderSettings[]; synced: readonly ProviderKey[]; cloud: readonly ProviderKey[]; sameAddress: SameAddress
}): ProviderSettings[] {
    return merged.map((provider) => {
        const find = (keys: readonly ProviderKey[]): string => keys.find((key) => key.providerId === provider.id && sameAddress(key.baseUrl, provider.baseUrl))?.apiKey ?? ''
        const mine = provider.apiKey, theirs = find(cloud), before = find(synced)
        // A provider that only now arrived here, e.g. after a reset, has no key because nobody could enter one, not because it was cleared.
        const known = current.some((own) => own.id === provider.id && sameAddress(own.baseUrl, provider.baseUrl))
        if (known && before === theirs) return provider
        return { ...provider, apiKey: theirs || (known && mine === before ? '' : mine) }
    })
}
