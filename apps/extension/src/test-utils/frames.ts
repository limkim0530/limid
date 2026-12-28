import { isTrustedContentSender, type FrameContextReader, type FrameTarget, type PageFrameContext } from '../platform/chrome/frames/chrome-frame-context'
import type { MessageSenderInfo } from '../background/management-handler'

/** Structural native sender for handler tests; browser frame identity is tested independently with the real adapter. */
export function contentSender(url: string, patch: Partial<MessageSenderInfo> = {}): MessageSenderInfo {
    return { id: 'ext', url, origin: new URL(url).origin, frameId: 0, documentId: 'document-0', tab: { id: 1, windowId: 1 }, ...patch }
}

export function frameContext(target: FrameTarget, policyUrls: readonly string[]): PageFrameContext {
    return { target, policyUrls, documents: [target] }
}

/** Current policy addresses are supplied independently of the page's pathname hint. */
export function fakeFrameContext(policyUrls?: readonly string[], currentUrls?: ReadonlyMap<string, string>): FrameContextReader {
    return {
        async resolveSender(sender) {
            if (!isTrustedContentSender(sender, sender.id ?? '')) return undefined
            if (sender.url.startsWith('about:') && !policyUrls) return undefined
            const url = new URL(currentUrls?.get(sender.url) ?? sender.url)
            return frameContext({ tabId: sender.tab.id, frameId: sender.frameId, documentId: sender.documentId }, policyUrls ?? [url.origin + url.pathname])
        },
        async resolveTarget(target, eventUrl) {
            if (target.frameId !== 0) return undefined
            const url = new URL(eventUrl ?? 'https://example.com/')
            if (!['https:', 'http:'].includes(url.protocol)) return undefined
            return frameContext({ ...target, documentId: target.documentId ?? 'document-0' }, policyUrls ?? [url.origin + url.pathname])
        },
        descendants: async () => [],
    }
}
