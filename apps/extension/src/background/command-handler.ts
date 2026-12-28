import type { DiagnosticLogger } from './diagnostics'
import { KernelUnavailable, type KernelClient } from './kernel-client'
import type { RegionCaptureEntry } from './region-capture-handler'

/** manifest `commands` keys. */
export const TRANSLATE_SELECTION_COMMAND = 'translate-selection'
export const CAPTURE_REGION_COMMAND = 'capture-region'

/** Structural subset of `chrome.tabs.Tab` as delivered to `commands.onCommand`. */
export interface CommandTab {
    id?: number | undefined
    windowId?: number | undefined
    url?: string | undefined
}

/**
 * "Translate selection": asks the page's kernel to open the Quick UI on the
 * live selection. No side panel, no user-gesture API; unknown commands and tabs
 * without an id are ignored, failures are only logged. On an excluded site the
 * kernel declines and that is only logged too.
 */
export function createCommandHandler(deps: { kernel: Pick<KernelClient, 'openQuickUi'>; log: DiagnosticLogger; captureRegion?: (entry: RegionCaptureEntry) => Promise<void> }) {
    return (command: string, tab: CommandTab | undefined): Promise<void> | undefined => {
        if (command === CAPTURE_REGION_COMMAND) {
            // Works on disabled and paused sites; unsupported pages only leave a diagnostic.
            if (!deps.captureRegion) return undefined
            return deps.captureRegion({ tab, mode: 'card' }).catch((error: unknown) => {
                deps.log({ event: 'region-capture.failed', detail: typeof (error as { reason?: unknown })?.reason === 'string' ? (error as { reason: string }).reason : 'unknown' })
            })
        }
        if (command !== TRANSLATE_SELECTION_COMMAND) return undefined
        const tabId = tab?.id
        if (tabId === undefined || !Number.isInteger(tabId) || tabId < 0) return undefined
        return deps.kernel.openQuickUi(tabId).then(
            (result) => {
                if (!result.opened) deps.log({ event: result.reason === 'disabled' ? 'command.disabled' : 'command.no-selection' })
                else if (import.meta.env.DEV) deps.log({ dev: true, event: 'command.opened' })
            },
            (error: unknown) => {
                deps.log({ event: 'command.no-receiver', detail: error instanceof KernelUnavailable ? error.reason : 'unknown' })
            },
        )
    }
}
