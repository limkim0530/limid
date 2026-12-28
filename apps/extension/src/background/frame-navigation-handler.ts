import type { FrameContextReader, FrameTarget } from '../platform/chrome/frames/chrome-frame-context'
import type { KernelClient } from './kernel-client'

/** Chrome delivers the identity; never derive ancestry from a URL or a page message. */
export function createFrameNavigationHandler(frames: FrameContextReader, kernel: Pick<KernelClient, 'refreshSiteContext'>) {
    return async (event: { tabId: number; frameId: number; documentId: string }): Promise<void> => {
        if (!Number.isInteger(event.tabId) || event.tabId < 0 || !Number.isInteger(event.frameId) || event.frameId < 0 || !event.documentId) return
        const target: FrameTarget = { tabId: event.tabId, frameId: event.frameId, documentId: event.documentId }
        const descendants = await frames.descendants(target)
        await Promise.allSettled(descendants.map(document => kernel.refreshSiteContext(document)))
    }
}
