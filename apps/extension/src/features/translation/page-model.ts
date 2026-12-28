import type { PublicError, SettingsProjectionV1, TranslationStartMessageV1 } from '@limid/contracts'

/** The model a site preference named for one request, kept with that request's result. */
export interface PageModel {
    providerName: string
    modelId: string
}

type Target = Pick<TranslationStartMessageV1['payload'], 'providerId' | 'modelId'>

export const SITE_MODEL_GONE: PublicError = {
    code: 'CONFIG_INVALID', message: 'The provider or model chosen for this site no longer exists.', retryable: true, reason: 'site-model-gone',
}

/** The provider and model in effect on this page. IDs of a deleted site model stay, so nothing falls back to another provider. */
export function pageTarget(projection: SettingsProjectionV1): Target {
    return {
        ...(projection.defaultProviderId ? { providerId: projection.defaultProviderId } : {}),
        ...(projection.defaultModelId ? { modelId: projection.defaultModelId } : {}),
    }
}

/** What this site chose for a request; undefined when the site chose nothing or the request belongs to an older result's model. */
export function requestPageModel(projection: SettingsProjectionV1, request: Target): PageModel | 'missing' | undefined {
    const { pageModel, defaultProviderId, defaultProviderName, defaultModelId } = projection
    if (!pageModel || !defaultModelId || request.providerId !== defaultProviderId || request.modelId !== defaultModelId) return undefined
    return pageModel === 'missing' ? 'missing' : { providerName: defaultProviderName ?? '', modelId: defaultModelId }
}
