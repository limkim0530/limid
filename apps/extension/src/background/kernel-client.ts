import { kernelResponseV1Schema, type KernelRequestV1, type KernelResponseV1, type QuickUiNotOpenedReason } from '@limid/contracts'
import type { FrameTarget } from '../platform/chrome/frames/chrome-frame-context'

export type KernelUnavailableReason = 'no-receiver' | 'invalid'
export class KernelUnavailable extends Error {
    constructor(readonly reason: KernelUnavailableReason) {
        super(`Content kernel unavailable: ${reason}`)
        this.name = 'KernelUnavailable'
    }
}

/** An omitted target broadcasts a text-free instruction; selection reads always specify both identities. */
export type TabMessenger = (tabId: number, message: KernelRequestV1, options?: { frameId?: number; documentId?: string }) => Promise<unknown>
export interface KernelClient {
    requestSelection(target: FrameTarget): Promise<{ text?: string; truncated: boolean }>
    openQuickUi(tabId: number): Promise<{ opened: boolean; reason?: QuickUiNotOpenedReason }>
    refreshSitePolicy(tabId: number): Promise<void>
    refreshSiteContext(target: FrameTarget): Promise<void>
}

/** A page answers when its main thread is free, and Chrome rejects when it is gone; a slow page is waited for. */
export function createKernelClient(sendMessage: TabMessenger): KernelClient {
    async function request<T extends KernelResponseV1['type']>(tabId: number, message: KernelRequestV1, expected: T, target?: { frameId: number; documentId: string }): Promise<Extract<KernelResponseV1, { type: T }>> {
        const raw = await sendMessage(tabId, message, target).catch(() => { throw new KernelUnavailable('no-receiver') })
        const parsed = kernelResponseV1Schema.safeParse(raw)
        if (!parsed.success || parsed.data.type !== expected) throw new KernelUnavailable('invalid')
        return parsed.data as Extract<KernelResponseV1, { type: T }>
    }
    return {
        async requestSelection(target) {
            const reply = await request(target.tabId, { version: 1, type: 'selection.get' }, 'selection', { frameId: target.frameId, documentId: target.documentId })
            return { ...(reply.payload.text !== undefined ? { text: reply.payload.text } : {}), truncated: reply.payload.truncated }
        },
        async openQuickUi(tabId) {
            const reply = await request(tabId, { version: 1, type: 'quick-ui.open-focused' }, 'quick-ui.opened')
            return { opened: reply.payload.opened, ...(reply.payload.reason !== undefined ? { reason: reply.payload.reason } : {}) }
        },
        async refreshSitePolicy(tabId) {
            await request(tabId, { version: 1, type: 'site-policy.refresh' }, 'site-policy.refreshed')
        },
        async refreshSiteContext(target) {
            await request(target.tabId, { version: 1, type: 'site-context.refresh' }, 'site-policy.refreshed', { frameId: target.frameId, documentId: target.documentId })
        },
    }
}
