import type { ContextualLookupRange, Locale } from '@limid/contracts'
import type { PageContextSource } from '../selection/page-context-api'
export type { ContextualLookupRange, Locale } from '@limid/contracts'
export type { PageContextData, PageContextFailure, PageContextPreparation } from '../selection/page-context-api'

export const CONTEXTUAL_LOOKUP_UI_KEY = '_contextualUi'
/** An immutable intent captured by the Root; the optional UI never owns a request. */
export interface LookupTicket { key: string; current: () => boolean; submit: () => boolean }
export interface LookupAutomation {
    get: () => boolean
    capture: (field: HTMLTextAreaElement) => LookupTicket | undefined
}
export interface QuickLookupAutomation extends Omit<LookupAutomation, 'capture'> {
    capture: (range: ContextualLookupRange) => LookupTicket | undefined
}
export interface QuickLookupView {
    text: string
    actionButton?: () => HTMLButtonElement | null
    currentTerm: string | undefined
    blocked: boolean
    canQuery: boolean
    speechAvailable: boolean
    speaking: boolean
    pageContext?: Pick<PageContextSource, 'prepare'> | null | undefined
    normalizeRange: (start: number, end: number) => ContextualLookupRange | undefined
    onComposition(active: boolean): void
    onQuery(range: ContextualLookupRange): boolean
    /** Opens the selected text on its own, without the sentence. */
    onTranslate(range: ContextualLookupRange): void
    onListen(): void
    onPagePreview?: ((open: boolean) => void) | undefined
}
export interface ResultSelectionView {
    body: HTMLElement
    capture(text: string): LookupTicket | undefined
    onSelectionStart(): void
}
interface ContextualLookupUiCommon {
    owner: object
    root: HTMLElement
    locale: Locale
    current(): boolean
    canQuery(): boolean
    onControl?: ((cancelPending: (() => void) | undefined, handle?: ContextualLookupUiHandle) => void) | undefined
}
export type ContextualLookupUiOptions = ContextualLookupUiCommon & (
    { mode: 'panel'; field: HTMLTextAreaElement; automatic?: LookupAutomation | undefined } |
    { mode: 'result'; view: ResultSelectionView } |
    { mode: 'quick'; view: QuickLookupView; automatic?: QuickLookupAutomation | undefined; onElements(field: HTMLTextAreaElement | null, identity: HTMLDivElement | null): void;
        onSuspend?: ((suspend: (() => void) | undefined) => void) | undefined;
        focusIdentity?: boolean | undefined }
)
/** The original text, the only place where a selection may look itself up. */
export type SourceLookupUiOptions = Exclude<ContextualLookupUiOptions, { mode: 'result' }>
export interface ContextualLookupUiHandle {
    /** Quick renders its existing speech control alongside the selection, outside the scrollport. */
    sourceTools?: HTMLElement
    termTools?: HTMLElement
    update: (options: ContextualLookupUiOptions) => void
    preview?: (event: MouseEvent) => void
    dismiss?: () => boolean
    cancelPending: () => void
    retire: () => void
}
export interface ContextualLookupUiApi { mount(options: ContextualLookupUiOptions): ContextualLookupUiHandle }
export type ContextualLookupUiContext = ContextualLookupUiOptions extends infer T ? T extends ContextualLookupUiOptions ? Omit<T, 'root'> : never : never
