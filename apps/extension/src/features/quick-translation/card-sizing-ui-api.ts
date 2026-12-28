import type { Locale, QuickCardLayout } from '@limid/contracts'
export type { Locale } from '@limid/contracts'

export const CARD_SIZING_UI_KEY = '_cardSizing'

/** The card owns task identity and position; this optional UI only owns its dimensions. */
export interface CardSizingContext {
    host: HTMLElement
    current(): { layout: QuickCardLayout; locale: Locale; active: boolean; task: object }
    begin(): boolean
    reposition(): void
}
export interface CardSizingUiHandle {
    update(): void
    dismiss(): boolean
    dragging(): boolean
    dispose(): void
}
/** Mount replaces the loading placeholder inside the current stable slot. */
export interface CardSizingUiApi { mount(slot: HTMLElement, context: CardSizingContext): CardSizingUiHandle }
