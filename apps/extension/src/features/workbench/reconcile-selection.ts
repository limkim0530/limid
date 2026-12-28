import type { WorkbenchSettings, WorkbenchSnapshot } from '@limid/contracts'

/** Preserve local text/languages, while removing stale references after configuration changes. */
export function reconcileSelection(snapshot: WorkbenchSnapshot, settings: WorkbenchSettings): { snapshot: WorkbenchSnapshot; changed: boolean } {
    if (snapshot.wordLookup === 'details') return { snapshot: { ...snapshot }, changed: false }
    const provider = settings.providers.find((item) => item.id === snapshot.providerId)
        ?? settings.providers.find((item) => item.id === settings.defaultProviderId)
        ?? settings.providers[0]
    const model = provider?.models.find((item) => provider.id === snapshot.providerId && item.id === snapshot.modelId)
        ?? provider?.models.find((item) => item.id === provider.defaultModelId)
        ?? provider?.models[0]
    const action = settings.actions.find((item) => item.id === snapshot.actionId)
        ?? settings.actions.find((item) => item.id === 'translate')
    const next = { ...snapshot, ...(snapshot.contextualLookup ? { contextualLookup: { ...snapshot.contextualLookup } } : {}) }
    if (provider && model) { next.providerId = provider.id; next.modelId = model.id }
    else { delete next.providerId; delete next.modelId }
    if (action) next.actionId = action.id
    else delete next.actionId
    return {
        snapshot: next,
        changed: snapshot.providerId !== next.providerId || snapshot.modelId !== next.modelId || snapshot.actionId !== next.actionId,
    }
}
