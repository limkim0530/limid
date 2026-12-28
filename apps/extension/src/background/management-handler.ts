import { managementRequestSchema, type ManagementResponse, type Settings } from '@limid/contracts'
import { toPublicError, TranslationError } from '@limid/core'
import { resolveCapabilities, validatePreferences, type ModelCatalogs } from '@limid/model-capabilities'
import { normalizeBaseUrl } from '@limid/provider-clients/shared'
import type { CatalogRepository } from '../platform/chrome/storage/chrome-catalog-repository'
import { SettingsConflictError, type SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { isTrustedContentSender } from '../platform/chrome/frames/chrome-frame-context'
import { isExtensionPage, type MessageSenderInfo } from './extension-page'
import type { LoadModelCatalogs } from './model-catalogs'

export { isExtensionPage, type MessageSenderInfo }

/** The area recognition overlay: our own page framed inside a tab. */
export function isRegionCapturePage(sender: MessageSenderInfo, extensionId: string): sender is MessageSenderInfo & { tab: { id: number; windowId: number; url?: string | undefined } } {
    const tab = sender.tab
    return isExtensionPage(sender, extensionId, 'region-capture.html') && tab !== undefined
        && Number.isInteger(tab.id) && (tab.id ?? -1) >= 0 && Number.isInteger(tab.windowId) && (tab.windowId ?? -1) >= 0
}

/** One of our content scripts on a regular web page: sent from a tab with an http(s) URL. */
export function isWebPageContentScript(sender: MessageSenderInfo, extensionId: string): sender is MessageSenderInfo & { url: string } {
    return isTrustedContentSender(sender, extensionId)
}

/** Preferences are validated against the same catalogs the worker translates with. */
export function validateProviderSettings(settings: Settings, catalogs: ModelCatalogs): Settings {
    const next = structuredClone(settings)
    for (const provider of next.providers) {
        provider.baseUrl = normalizeBaseUrl(provider.baseUrl).url.toString()
        for (const model of provider.models) {
            const profile = resolveCapabilities({ protocol: provider.protocol, modelId: model.id, override: model.capabilities, catalogs })
            const validated = validatePreferences(model.generationPreferences, profile.capabilities)
            if (validated.warnings.some((warning) => warning.code === 'OUT_OF_RANGE')) throw new TranslationError('CONFIG_INVALID', 'A model preference is outside its supported range.', { reason: 'preference-out-of-range' })
            model.generationPreferences = validated.effective
        }
    }
    for (const action of next.actions) {
        for (const override of action.overrides) {
            // Overrides are keyed by provider + model; the provider's protocol decides which catalog applies.
            const provider = next.providers.find((item) => item.id === override.providerId)
            if (!provider) throw new TranslationError('CONFIG_INVALID', 'An action override refers to a missing provider.', { reason: 'override-provider-missing' })
            const model = provider.models.find((item) => item.id === override.modelId)
            const profile = resolveCapabilities({ protocol: provider.protocol, modelId: override.modelId, override: model?.capabilities, catalogs })
            const validated = validatePreferences(override.generationPreferences, profile.capabilities)
            if (validated.warnings.some((warning) => warning.code === 'OUT_OF_RANGE')) throw new TranslationError('CONFIG_INVALID', 'An action preference is outside its supported range.', { reason: 'preference-out-of-range' })
            override.generationPreferences = validated.effective
        }
    }
    return next
}

export interface ManagementHandlerOptions {
    /** Diagnostics for a reset; never carries settings content. */
    onReset?: (outcome: 'settings.reset' | 'settings.reset-failed') => void
    /** Remote capability catalog cache. Without it the catalog messages answer "not stored". */
    catalog?: CatalogRepository
    /** Diagnostics for catalog writes; `detail` is the entry count. */
    onCatalog?: (outcome: 'catalog.saved' | 'catalog.cleared', detail?: string) => void
}

export function createManagementHandler(settings: SettingsRepository, extensionId: string, loadCatalogs: LoadModelCatalogs, options: ManagementHandlerOptions = {}) {
    const catalogResponse = async (): Promise<ManagementResponse> => {
        const snapshot = await options.catalog?.load()
        return snapshot ? { version: 1, type: 'management.catalog', payload: snapshot } : { version: 1, type: 'management.catalog' }
    }
    return (raw: unknown, sender: MessageSenderInfo): Promise<ManagementResponse> | undefined => {
        if (!isExtensionPage(sender, extensionId, 'options.html')) return undefined
        const parsed = managementRequestSchema.safeParse(raw)
        if (!parsed.success) {
            const type = typeof raw === 'object' && raw !== null && 'type' in raw ? raw.type : undefined
            if (type === 'management.settings.save') {
                const issue = parsed.error.issues[0]
                const reason = (issue as { params?: { reason?: unknown } } | undefined)?.params?.reason
                return Promise.resolve({ version: 1, type: 'error', payload: { error: {
                    code: 'CONFIG_INVALID', message: issue?.message ?? 'Invalid settings.', retryable: false, reason: typeof reason === 'string' ? reason : 'settings-invalid',
                } } })
            }
            if (type === 'management.catalog.save') {
                // A catalog that fails the strict snapshot schema is never written.
                return Promise.resolve({ version: 1, type: 'error', payload: { error: {
                    code: 'CONFIG_INVALID', message: 'The model catalog is not in a supported shape.', retryable: false, reason: 'catalog-invalid',
                } } })
            }
            return undefined
        }
        const run = async (): Promise<ManagementResponse> => {
            try {
                switch (parsed.data.type) {
                    case 'management.catalog.get':
                        return await catalogResponse()
                    case 'management.catalog.save': {
                        if (!options.catalog) throw new TranslationError('CONFIG_INVALID', 'The model catalog is not available.', { reason: 'catalog-invalid' })
                        // An empty catalog (e.g. the site changed shape) never replaces a useful one.
                        const count = parsed.data.payload.catalog.entries.length
                        if (count === 0) throw new TranslationError('CONFIG_INVALID', 'The model catalog contains no models.', { reason: 'catalog-invalid' })
                        await options.catalog.save(parsed.data.payload)
                        options.onCatalog?.('catalog.saved', String(count))
                        return await catalogResponse()
                    }
                    case 'management.catalog.clear':
                        await options.catalog?.clear()
                        options.onCatalog?.('catalog.cleared')
                        return await catalogResponse()
                    case 'management.settings.save': {
                        const catalogs = await loadCatalogs()
                        // Its models would pass for unknown ones and lose their chosen parameters.
                        if (!catalogs.packaged) throw new TranslationError('STORAGE_FAILED', 'Could not read the built-in model catalog.', { reason: 'packaged-catalog', retryable: true })
                        await settings.save(validateProviderSettings(parsed.data.payload, catalogs))
                        break
                    }
                    case 'management.settings.reset':
                        // Remove only; the following load takes the "nothing stored -> defaults" path.
                        // The catalog is a separate, regenerable cache and is left alone.
                        try {
                            await settings.reset()
                        } catch (error) {
                            options.onReset?.('settings.reset-failed')
                            throw error
                        }
                        options.onReset?.('settings.reset')
                        break
                    case 'management.settings.get':
                        break
                }
                return { version: 1, type: 'management.settings', payload: await settings.load() }
            } catch (error) {
                if (error instanceof SettingsConflictError) return { version: 1, type: 'management.conflict' }
                return { version: 1, type: 'error', payload: { error: toPublicError(error) } }
            }
        }
        return run()
    }
}
