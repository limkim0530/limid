import { describe, expect, it, vi } from 'vitest'
import { createKernelClient, KernelUnavailable, type TabMessenger } from './kernel-client'

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(accept => { resolve = accept }); return { promise, resolve } }
const target = { tabId: 4, frameId: 3, documentId: 'document-3' }

describe('createKernelClient', () => {
    it('targets the exact current frame document and returns the validated selection', async () => {
        const calls: unknown[] = []
        const send: TabMessenger = async (tabId, message, options) => { calls.push([tabId, message, options]); return { version: 1, type: 'selection', payload: { text: 'a\nb', truncated: false } } }
        const client = createKernelClient(send)
        await expect(client.requestSelection(target)).resolves.toEqual({ text: 'a\nb', truncated: false })
        expect(calls).toEqual([[4, { version: 1, type: 'selection.get' }, { frameId: 3, documentId: 'document-3' }]])
    })

    it('omits text when the kernel had no selection', async () => {
        const client = createKernelClient(async () => ({ version: 1, type: 'selection', payload: { truncated: false } }))
        await expect(client.requestSelection(target)).resolves.toEqual({ truncated: false })
    })

    it('maps a rejected send to no-receiver', async () => {
        const client = createKernelClient(async () => { throw new Error('Could not establish connection') })
        await expect(client.requestSelection(target)).rejects.toMatchObject({ reason: 'no-receiver' })
    })

    it('maps invalid, undefined or mismatched replies to invalid', async () => {
        for (const reply of [undefined, null, 'x', { version: 1, type: 'selection', payload: { text: '', truncated: false } }, { version: 1, type: 'quick-ui.opened', payload: { opened: true } }]) {
            const client = createKernelClient(async () => reply)
            await expect(client.requestSelection(target), JSON.stringify(reply)).rejects.toBeInstanceOf(KernelUnavailable)
            await expect(client.requestSelection(target)).rejects.toMatchObject({ reason: 'invalid' })
        }
    })

    it('waits for a page that answers late, without a timer', async () => {
        vi.useFakeTimers()
        try {
            const reply = deferred<unknown>(), settled = vi.fn()
            const pending = createKernelClient(() => reply.promise).requestSelection(target)
            void pending.then(settled, settled)
            expect(vi.getTimerCount()).toBe(0)
            await vi.advanceTimersByTimeAsync(3_600_000)
            expect(settled).not.toHaveBeenCalled()
            reply.resolve({ version: 1, type: 'selection', payload: { text: 'a\nb', truncated: false } })
            await expect(pending).resolves.toEqual({ text: 'a\nb', truncated: false })
        } finally { vi.useRealTimers() }
    })

    it('opens the Quick UI and returns the opened flag, with the reason when declined', async () => {
        const client = createKernelClient(async (_tabId, message) => {
            expect(message).toEqual({ version: 1, type: 'quick-ui.open-focused' })
            return { version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'disabled' } }
        })
        await expect(client.openQuickUi(9)).resolves.toEqual({ opened: false, reason: 'disabled' })
        const opened = createKernelClient(async () => ({ version: 1, type: 'quick-ui.opened', payload: { opened: true } }))
        await expect(opened.openQuickUi(9)).resolves.toEqual({ opened: true })
    })

    it('asks the kernel to refresh its site policy and resolves on the acknowledgement', async () => {
        const calls: unknown[] = []
        const client = createKernelClient(async (tabId, message, options) => { calls.push([tabId, message, options]); return { version: 1, type: 'site-policy.refreshed' } })
        await expect(client.refreshSitePolicy(5)).resolves.toBeUndefined()
        expect(calls).toEqual([[5, { version: 1, type: 'site-policy.refresh' }, undefined]])
        const missing = createKernelClient(async () => { throw new Error('Could not establish connection') })
        await expect(missing.refreshSitePolicy(5)).rejects.toMatchObject({ reason: 'no-receiver' })
        const wrong = createKernelClient(async () => ({ version: 1, type: 'quick-ui.opened', payload: { opened: true } }))
        await expect(wrong.refreshSitePolicy(5)).rejects.toMatchObject({ reason: 'invalid' })
    })
})
