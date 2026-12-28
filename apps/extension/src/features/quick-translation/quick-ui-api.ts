import type { AppearancePreferences, Locale, QuickCardLayout, QuickCardPlacement, QuickCardPosition, Theme } from '@limid/contracts'
import type { ContentScriptContext } from 'wxt/utils/content-script-context'
import type { SelectionSnapshot } from '../selection/selection-snapshot'
import type { SelectionWriteback } from '../selection/selection-writeback'
import type { PageContextSource } from '../selection/page-context-api'

/**
 * Contract between the Content Kernel and the lazily loaded Quick UI bundle.
 *
 * WXT builds content scripts as single IIFE files, so the React UI cannot be a
 * code-split chunk of the kernel. Instead `entrypoints/quick-ui.ts` is built as
 * a separate web-accessible script that registers itself on this global key;
 * the kernel imports it by URL on first use.
 */
export const QUICK_UI_GLOBAL_KEY = '__limidQuickUi__'

export const QUICK_UI_HOST_TAG = 'limid-quick-ui'
export const TRIGGER_HOST_TAG = 'limid-trigger'

/** What one card shows; a pinned card replaces it in place. */
export interface QuickUiContent {
    /** The text may be cut at the code point limit; see `truncated`. */
    selection: SelectionSnapshot
    /** Kernel-owned, revocable writer for the page's live editable caret; omitted when the selection text was cut. */
    writeback?: SelectionWriteback
    /** The selection text was cut at the code point limit. */
    truncated?: boolean
    /** The selection is inside a text field or text area; such cards always use the standard layout. */
    control?: boolean
    /** Only the current actual Kernel capture; entry copies never retain this capability. */
    pageContext?: PageContextSource
}

export interface QuickUiOpenOptions extends QuickUiContent {
    ctx: ContentScriptContext
    /** Theme from the page policy; applied to the host before the card mounts. */
    theme: Theme
    /** Interface language from the page policy; the card renders in it from its first frame. */
    locale: Locale
    /** Global size, spacing and raw accent color, independent of the task. */
    appearance: AppearancePreferences
    /** Preferred layout from the page policy; editable text control selections always render the standard card. */
    layout: QuickCardLayout
    /** Initial pin state, from `quickCard.startPinned`; the pin button never writes the setting. */
    pinned: boolean
    /** Where the card opens; with `remembered` and no saved position yet it still opens near the selection. */
    placement: QuickCardPlacement
    /** The remembered edge anchor from the page policy. */
    position?: QuickCardPosition
    onClose: () => void
}

export interface QuickUiHandle {
    close(): void
    /** Same Document retains its task and stream; only unsent intent is suspended. */
    setPageActive(active: boolean): void
    /** Retire context operations while retaining a pinned result; resuming never replays a request. */
    setContextEnabled(enabled: boolean): void
    /** The kernel forwards theme changes from a policy refresh to an open card. */
    setTheme(theme: Theme): void
    /** The kernel forwards interface language changes from a policy refresh to an open card. */
    setLocale(locale: Locale): void
    /** Update only host visual attributes and the existing positioning path. */
    setAppearance(appearance: AppearancePreferences): void
    /** False once the card has closed. */
    isPinned(): boolean
    /** Current visible source metadata only; the kernel retains all DOM and field contents. */
    isControlContent(): boolean
    /** Pinned cards take the next selection in place; false means the card is gone and the kernel must open a new one. */
    update(next: QuickUiContent): boolean
}

export interface QuickUiApi {
    open(options: QuickUiOpenOptions): Promise<QuickUiHandle>
}

export function readQuickUiApi(): QuickUiApi | undefined {
    const candidate = (globalThis as Record<string, unknown>)[QUICK_UI_GLOBAL_KEY]
    if (typeof candidate === 'object' && candidate !== null && typeof (candidate as QuickUiApi).open === 'function') {
        return candidate as QuickUiApi
    }
    return undefined
}

export function registerQuickUiApi(api: QuickUiApi): void {
    ;(globalThis as Record<string, unknown>)[QUICK_UI_GLOBAL_KEY] = api
}
