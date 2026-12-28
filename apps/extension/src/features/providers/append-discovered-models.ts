import type { ProviderSettings } from '@limid/contracts'

export type AppendDiscoveredModelsResult = { kind: 'added'; provider: ProviderSettings; firstAddedIndex: number } | { kind: 'unchanged' | 'capacity' }

/** Only the untouched factory placeholder can be removed by discovery. */
export function isPristineModelPlaceholder(provider: ProviderSettings): boolean {
    const model = provider.models[0]
    return provider.models.length === 1 && model?.id === '' && provider.defaultModelId === '' && model.capabilities === undefined
        && Object.keys(model.generationPreferences).length === 1 && Object.keys(model.generationPreferences.reasoning).length === 1
        && model.generationPreferences.reasoning.mode === 'provider-default'
}

export function discoveredModelSlots(provider: ProviderSettings): number {
    return Math.max(0, 50 - (isPristineModelPlaceholder(provider) ? 0 : provider.models.length))
}

/** Read the latest draft; preserve existing model objects, overrides and legal defaults. */
export function appendDiscoveredModels(provider: ProviderSettings, resultIds: readonly string[], selected: ReadonlySet<string>): AppendDiscoveredModelsResult {
    const configured = new Set(provider.models.map(model => model.id.trim()))
    const fresh = [...new Set(resultIds)].filter(id => selected.has(id) && !configured.has(id))
    if (fresh.length === 0) return { kind: 'unchanged' }
    if (fresh.length > discoveredModelSlots(provider)) return { kind: 'capacity' }
    const pristine = isPristineModelPlaceholder(provider)
    const models = pristine ? [] : [...provider.models]
    const firstAddedIndex = models.length
    for (const id of fresh) models.push({ id, generationPreferences: { reasoning: { mode: 'provider-default' } } })
    return { kind: 'added', firstAddedIndex, provider: { ...provider, models, defaultModelId: pristine ? fresh[0] ?? '' : provider.defaultModelId } }
}
