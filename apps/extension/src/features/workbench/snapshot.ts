import { MAX_HISTORY_RESULT_LENGTH, type HistoryItemV1, type WorkbenchSnapshot } from '@limid/contracts'
import type { RestorableTranslationState, TranslationViewState } from '../translation/use-translation'

export type WorkbenchForm = Pick<WorkbenchSnapshot, 'text' | 'sourceLanguage' | 'targetLanguage' | 'autoTargets' | 'lookupSourceLanguage' | 'providerId' | 'modelId' | 'actionId' | 'contextualLookup' | 'wordLookup'>
export type RestorableResult = RestorableTranslationState

export interface WorkbenchEntry {
    form: WorkbenchForm
    result: RestorableResult
    /** A previous result kept only in memory while this form is an unrun draft. */
    unrunDraft?: true
}

/** Only input fields cross the boundary; result metadata never becomes a runnable selection. */
export function workbenchForm(input: Omit<WorkbenchForm, 'wordLookup'> & { wordLookup?: 'preview' | 'details' | undefined }): WorkbenchForm {
    return {
        text: input.text, sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage,
        ...(input.targetLanguage === 'auto' && input.autoTargets ? { autoTargets: { first: input.autoTargets.first, second: input.autoTargets.second } } : {}),
        ...(input.wordLookup === 'details' && input.lookupSourceLanguage !== undefined ? { lookupSourceLanguage: input.lookupSourceLanguage } : {}),
        ...(input.providerId === undefined ? {} : { providerId: input.providerId }),
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
        ...(input.actionId === undefined ? {} : { actionId: input.actionId }),
        ...(input.contextualLookup === undefined ? {} : { contextualLookup: { start: input.contextualLookup.start, end: input.contextualLookup.end } }),
        ...(input.wordLookup === 'details' ? { wordLookup: 'details' } : {}),
    }
}

/** A local cache contains data only, and a running task is restorable as stopped. */
export function restorableResult(state: TranslationViewState): RestorableResult {
    const result = structuredClone({
        ...state,
        status: state.status === 'connecting' || state.status === 'streaming' ? 'cancelled' as const : state.status,
        text: state.text.slice(0, MAX_HISTORY_RESULT_LENGTH),
    })
    if (state.text.length > MAX_HISTORY_RESULT_LENGTH) result.truncated = true
    return result
}

export function fromWorkbenchSnapshot(snapshot: WorkbenchSnapshot): WorkbenchEntry {
    const form = workbenchForm(snapshot)
    return {
        form,
        result: {
            status: snapshot.status, text: snapshot.result, outputRenderingFormat: snapshot.outputRenderingFormat, input: workbenchForm(form),
            ...(snapshot.resultTruncated === undefined ? {} : { truncated: snapshot.resultTruncated }),
            ...(snapshot.language ? { language: { ...snapshot.language } } : {}),
        },
    }
}

export function fromHistoryItem(item: HistoryItemV1): WorkbenchEntry {
    const entry = fromWorkbenchSnapshot({ ...workbenchForm(item), result: item.result, outputRenderingFormat: item.outputRenderingFormat, status: 'completed', ...(item.resultTruncated === undefined ? {} : { resultTruncated: item.resultTruncated }) })
    entry.result.historyId = item.id
    if (item.usage) entry.result.usage = { ...item.usage }
    entry.result.language = {
        targetLanguage: item.targetLanguage,
        ...(item.sourceLanguage === 'auto' ? { sourceKind: 'unknown' } : { sourceLanguage: item.sourceLanguage, sourceKind: 'explicit' }),
    }
    return entry
}

/** Serialize the original result input, with a strict whitelist and no errors, keys or navigation stack. */
export function toWorkbenchSnapshot(form: WorkbenchForm, state: TranslationViewState, unrunDraft = false): WorkbenchSnapshot {
    if (unrunDraft) return { ...workbenchForm(form), result: '', outputRenderingFormat: 'inherit', status: 'idle' }
    const truncated = state.text.length > MAX_HISTORY_RESULT_LENGTH ? true : state.truncated
    return {
        ...workbenchForm(state.input ?? form), result: state.text.slice(0, MAX_HISTORY_RESULT_LENGTH),
        outputRenderingFormat: state.outputRenderingFormat,
        status: state.status === 'connecting' || state.status === 'streaming' ? 'cancelled' : state.status,
        ...(truncated === undefined ? {} : { resultTruncated: truncated }),
        ...(state.language ? { language: { ...state.language } } : {}),
    }
}
