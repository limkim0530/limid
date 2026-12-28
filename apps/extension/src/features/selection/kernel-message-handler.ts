import type { KernelRequestV1, KernelResponseV1 } from '@limid/contracts'
import type { SelectionSnapshot } from './selection-snapshot'

/**
 * Content Kernel side of the `kernel.v1` messages.
 *
 * Trust boundary: only messages from this extension's own worker are handled,
 * i.e. `sender.id` equals the extension id and there is no `sender.tab`.
 * Page scripts run in the main world and cannot reach `runtime.onMessage` of
 * a content script. Type-only imports keep zod out of the kernel bundle.
 */
/** Mirrors `MAX_TRANSLATION_TEXT_CODE_POINTS`; kept local so the kernel imports only types from contracts. */
export const KERNEL_SELECTION_LIMIT = 20_000

export interface KernelMessageSender {
    id?: string
    tab?: unknown
}

export interface KernelMessageHandlerDeps {
    extensionId: string
    /** Live selection (never the trigger's cached copy). */
    getSelection: () => SelectionSnapshot | undefined
    openQuickUi: (snapshot: SelectionSnapshot) => Promise<void> | void
    /** Site policy: while this page is excluded, `quick-ui.open` is declined; `selection.get` still answers. */
    isEnabled: () => boolean
    /** Ask the worker again whether this page is enabled (after `site-policy.refresh`). */
    refreshPolicy: () => void
    refreshContext: () => void
    isFocusedLeaf: () => boolean
}

export type KernelMessageHandler = (message: unknown, sender: KernelMessageSender, sendResponse: (response: KernelResponseV1) => void) => boolean

function isKernelRequest(message: unknown): message is KernelRequestV1 {
    if (typeof message !== 'object' || message === null) return false
    const candidate = message as { version?: unknown; type?: unknown }
    return !('payload' in candidate) && candidate.version === 1 && (candidate.type === 'selection.get' || candidate.type === 'quick-ui.open' || candidate.type === 'quick-ui.open-focused' || candidate.type === 'site-policy.refresh' || candidate.type === 'site-context.refresh')
}

/** Cuts after `max` code points, never inside a surrogate pair; shared with the card path. */
export function limitCodePoints(text: string, max: number): { text: string; truncated: boolean } {
    let count = 0
    let index = 0
    for (const char of text) {
        if (count === max) return { text: text.slice(0, index), truncated: true }
        count += 1
        index += char.length
    }
    return { text, truncated: false }
}

export function isFocusedLeafDocument(doc: Document): boolean {
    return doc.hasFocus() && doc.visibilityState === 'visible' && !['IFRAME', 'FRAME'].includes(doc.activeElement?.tagName ?? '')
}

export function createKernelMessageHandler(deps: KernelMessageHandlerDeps): KernelMessageHandler {
    return (message, sender, sendResponse) => {
        if (sender.id !== deps.extensionId || sender.tab !== undefined) return false
        if (!isKernelRequest(message)) return false
        switch (message.type) {
            case 'selection.get': {
                const snapshot = deps.getSelection()
                if (!snapshot) {
                    sendResponse({ version: 1, type: 'selection', payload: { truncated: false } })
                    return false
                }
                const limited = limitCodePoints(snapshot.text, KERNEL_SELECTION_LIMIT)
                sendResponse({ version: 1, type: 'selection', payload: { text: limited.text, truncated: limited.truncated } })
                return false
            }
            case 'quick-ui.open-focused':
            case 'quick-ui.open': {
                if (message.type === 'quick-ui.open-focused' && !deps.isFocusedLeaf()) return false
                if (!deps.isEnabled()) {
                    sendResponse({ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'disabled' } })
                    return false
                }
                const snapshot = deps.getSelection()
                if (!snapshot) {
                    sendResponse({ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'no-selection' } })
                    return false
                }
                // Reply before the card finishes mounting; the worker only needs to know we took it.
                void deps.openQuickUi(snapshot)
                sendResponse({ version: 1, type: 'quick-ui.opened', payload: { opened: true } })
                return false
            }
            case 'site-context.refresh':
                deps.refreshContext()
                sendResponse({ version: 1, type: 'site-policy.refreshed' })
                return false
            case 'site-policy.refresh': {
                // Acknowledge at once; the new verdict arrives through the kernel's own request to the worker.
                sendResponse({ version: 1, type: 'site-policy.refreshed' })
                deps.refreshPolicy()
                return false
            }
        }
    }
}
