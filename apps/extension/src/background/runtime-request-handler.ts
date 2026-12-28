import { runtimeRequestV1Schema, type RuntimeResponseV1, type WorkbenchSnapshot } from '@limid/contracts'
import { toPublicError } from '@limid/core'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { DiagnosticLogger } from './diagnostics'
import { isExtensionPage, isRegionCapturePage, isWebPageContentScript, type MessageSenderInfo } from './management-handler'
import { projectPageSettings } from './site-policy-handler'
import { frameContextUnavailable } from './frame-source'
import type { FrameContextReader } from '../platform/chrome/frames/chrome-frame-context'

export interface RuntimeRequestHandlerDeps {
    extensionId: string
    frames: FrameContextReader
    settings: SettingsRepository
    openOptionsPage: () => Promise<void>
    log?: DiagnosticLogger
    /** Area recognition; requests are only routed for their own senders. */
    regionCapture?: RegionCaptureRequests
}

export interface RegionCaptureRequests {
    start(windowId: number): Promise<RuntimeResponseV1>
    claim(session: string, tabId: number): Promise<RuntimeResponseV1>
    /** Called synchronously so the overlay click can still open the side panel; `openPanel` is false for panel-started captures. */
    handoff(snapshot: WorkbenchSnapshot, windowId: number, openPanel: boolean): Promise<RuntimeResponseV1>
}

export interface RuntimeRequestHandler {
    /**
     * Returns `undefined` for messages that are not v1 runtime requests so other
     * listeners can handle them. Otherwise returns a promise of the response.
     */
    handle(raw: unknown, sender?: MessageSenderInfo): Promise<RuntimeResponseV1> | undefined
}

export function createRuntimeRequestHandler(deps: RuntimeRequestHandlerDeps): RuntimeRequestHandler {
    return {
        handle(raw, sender) {
            if (!sender) return undefined
            const panel = isExtensionPage(sender, deps.extensionId, 'sidepanel.html')
            const overlay = isRegionCapturePage(sender, deps.extensionId)
            if (!panel && !overlay && !isExtensionPage(sender, deps.extensionId, 'options.html') && !isWebPageContentScript(sender, deps.extensionId)) return undefined
            const parsed = runtimeRequestV1Schema.safeParse(raw)
            if (!parsed.success) {
                return undefined
            }
            const request = parsed.data
            switch (request.type) {
                case 'site-policy.get':
                case 'quick-card.position.set':
                    // Answered by site-policy-handler / quick-card-handler, which need the sender; extension pages get no reply.
                    return undefined

                case 'settings.projection.get': {
                    return (async (): Promise<RuntimeResponseV1> => {
                        const content = isWebPageContentScript(sender, deps.extensionId)
                        const context = content ? await deps.frames.resolveSender(sender, request.payload?.path) : undefined
                        if (content && !context) throw frameContextUnavailable()
                        const settings = await deps.settings.load()
                        // Area recognition reads the page it covers, so it follows that site's preferences.
                        return { version: 1, type: 'settings.projection', payload: projectPageSettings(settings, overlay ? sender.tab.url : context?.policyUrls) }
                    })().catch(failure)
                }

                case 'options.open':
                    return deps
                        .openOptionsPage()
                        .then((): RuntimeResponseV1 => ({ version: 1, type: 'ok' }))
                        .catch((error: unknown) => failure(error))

                case 'region-capture.start':
                    if (!panel || !deps.regionCapture) return undefined
                    return deps.regionCapture.start(request.payload.windowId).catch(failure)

                case 'region-capture.claim':
                    if (!overlay || !deps.regionCapture) return undefined
                    return deps.regionCapture.claim(request.payload.session, sender.tab.id).catch(failure)

                case 'region-capture.handoff':
                    if (!overlay || !deps.regionCapture) return undefined
                    return deps.regionCapture.handoff(request.payload.snapshot, sender.tab.windowId, request.payload.openPanel).catch(failure)
            }
        },
    }
}

function failure(error: unknown): RuntimeResponseV1 {
    return { version: 1, type: 'error', payload: { error: toPublicError(error) } }
}
