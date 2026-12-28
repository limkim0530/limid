import type { WorkbenchSettings } from '@limid/contracts'
import type { WorkbenchForm } from './snapshot'

export type WorkbenchDefaults = Pick<WorkbenchForm, 'sourceLanguage' | 'targetLanguage'> & {
    autoTargets: WorkbenchForm['autoTargets']
    providerId: WorkbenchForm['providerId']
    modelId: WorkbenchForm['modelId']
}

/** Explicit undefined values also clear unused selections when these defaults are applied. */
export function settingsDefaults(settings: WorkbenchSettings): WorkbenchDefaults {
    const provider = settings.providers.find(item => item.id === settings.defaultProviderId) ?? settings.providers[0]
    const model = provider?.models.find(item => item.id === provider.defaultModelId) ?? provider?.models[0]
    return {
        sourceLanguage: settings.translation.sourceLanguage,
        targetLanguage: settings.translation.targetLanguage,
        autoTargets: settings.translation.targetLanguage === 'auto' ? { ...settings.translation.autoTargets } : undefined,
        providerId: provider?.id,
        modelId: model?.id,
    }
}

/** Only runnable defaults matter; display preferences and unused automatic targets do not. */
export function differsFromSettings(form: WorkbenchForm, settings: WorkbenchSettings): boolean {
    const defaults = settingsDefaults(settings)
    const providerId = form.providerId === '' ? undefined : form.providerId
    const modelId = form.modelId === '' ? undefined : form.modelId
    return form.sourceLanguage !== defaults.sourceLanguage || form.targetLanguage !== defaults.targetLanguage
        || providerId !== defaults.providerId || modelId !== defaults.modelId
        || defaults.targetLanguage === 'auto' && (form.autoTargets?.first !== defaults.autoTargets?.first || form.autoTargets?.second !== defaults.autoTargets?.second)
}
