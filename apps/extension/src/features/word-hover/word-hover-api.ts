import type { AutoTargets, Locale } from '@limid/contracts'
export type { Locale, TranslationLanguage } from '@limid/contracts'
import type { SpeechOperation, SpeechViewState } from '../speech/use-speech'

export const WORD_HOVER_KEY = '_wordUi'
export interface WordDetailsInput { text: string; sourceLanguage: 'auto'; targetLanguage: string; autoTargets?: AutoTargets | undefined; lookupSourceLanguage?: string | undefined; providerId: string; modelId: string; actionId: 'translate'; wordLookup: 'details' }
export interface WordCollectInput { term: string; description: string; sourceLanguage: string; targetLanguage: string }
export interface WordHoverOptions {
    /** Includes the task, input/raw identity, client/reader and configuration revision. */
    owner: object
    current(): boolean
    root: HTMLElement
    revision: number
    providerId: string
    modelId: string
    targetLanguage: string
    autoTargets?: AutoTargets | undefined
    /** The result's own language; the original text's language never applies to its words. A word in another script ignores it. */
    lookupSourceLanguage?: string | undefined
    locale: Locale
    presentation: string
    lookupId(term: string, sourceLanguage: string): Promise<string | undefined>
    collect(entry: WordCollectInput): Promise<string>
    forget(id: string): Promise<void>
    subscribe?: ((listener: () => void) => () => void) | undefined
    reader: {
        available: boolean
        getState(): SpeechViewState
        speak(target: `word:${string}`, term: string, language: string | undefined): SpeechOperation
        stop(operation: SpeechOperation): void
    }
    openDetails(input: WordDetailsInput): boolean
}
export interface WordHoverHandle {
    update(options: WordHoverOptions): void
    dismiss(): void
    retire(): void
}
export interface WordHoverApi { mount(options: WordHoverOptions): WordHoverHandle }
export function readWordHoverApi(): WordHoverApi | undefined {
    const api = (globalThis as Record<string, unknown>)[WORD_HOVER_KEY] as WordHoverApi | undefined
    return api && typeof api.mount === 'function' ? api : undefined
}
