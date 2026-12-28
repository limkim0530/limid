import type { TranslationStartMessageV1 } from '@limid/contracts'
import type { TranslationViewState } from './use-translation'

type Input = TranslationStartMessageV1['payload']

/** Result origin wins over an unrun form. A new ordinary task always resolves its own language. */
export function resultSelectionInput(text: string, result: TranslationViewState, defaults: Partial<Input>): Pick<Input, 'text' | 'actionId' | 'sourceLanguage' | 'targetLanguage' | 'autoTargets' | 'providerId' | 'modelId'> {
    const providerId = result.resolution?.providerId ?? result.input?.providerId ?? defaults.providerId
    const modelId = result.resolution?.modelId ?? result.input?.modelId ?? defaults.modelId
    return { text, actionId: 'translate', sourceLanguage: 'auto', targetLanguage: 'auto',
        ...(providerId === undefined ? {} : { providerId }), ...(modelId === undefined ? {} : { modelId }),
        ...(defaults.autoTargets ? { autoTargets: { ...defaults.autoTargets } } : {}) }
}

export function validResultSelectionInput(input: Input): boolean {
    return input.actionId === 'translate' && input.sourceLanguage === 'auto' && input.targetLanguage === 'auto'
        && input.contextualLookup === undefined && input.wordLookup === undefined && input.lookupSourceLanguage === undefined
        && input.settingsRevision === undefined && input.forceRefresh === undefined
        && input.text.trim() === input.text && !!input.text && input.text.length <= 40_000
        && !/[\uD800-\uDFFF]/u.test(input.text) && Array.from(input.text).length <= 20_000
}
