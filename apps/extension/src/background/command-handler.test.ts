import { describe, expect, it } from 'vitest'
import { CAPTURE_REGION_COMMAND, createCommandHandler, TRANSLATE_SELECTION_COMMAND } from './command-handler'
import type { DiagnosticEvent } from './diagnostics'
import { KernelUnavailable } from './kernel-client'
import type { RegionCaptureEntry } from './region-capture-handler'

function setup(openQuickUi: (tabId: number) => Promise<{ opened: boolean; reason?: 'no-selection' | 'disabled' }>) {
    const events: DiagnosticEvent[] = []
    const calls: number[] = []
    const handler = createCommandHandler({ kernel: { openQuickUi: (tabId) => { calls.push(tabId); return openQuickUi(tabId) } }, log: (event) => events.push(event) })
    return { handler, events, calls }
}

describe('createCommandHandler', () => {
    it('ignores unknown commands and tabs without an id', () => {
        const { handler, calls } = setup(async () => ({ opened: true }))
        expect(handler('_execute_action', { id: 1 })).toBeUndefined()
        expect(handler(TRANSLATE_SELECTION_COMMAND, undefined)).toBeUndefined()
        expect(handler(TRANSLATE_SELECTION_COMMAND, {})).toBeUndefined()
        expect(handler(TRANSLATE_SELECTION_COMMAND, { id: -1 })).toBeUndefined()
        expect(calls).toEqual([])
    })

    it('asks the kernel to open the Quick UI and logs the outcome', async () => {
        const { handler, events, calls } = setup(async () => ({ opened: true }))
        await handler(TRANSLATE_SELECTION_COMMAND, { id: 3 })
        expect(calls).toEqual([3])
        expect(events).toEqual([{ dev: true, event: 'command.opened' }])
    })

    it('logs when there was no selection', async () => {
        const { handler, events } = setup(async () => ({ opened: false }))
        await handler(TRANSLATE_SELECTION_COMMAND, { id: 3 })
        const explicit = setup(async () => ({ opened: false, reason: 'no-selection' }))
        await explicit.handler(TRANSLATE_SELECTION_COMMAND, { id: 3 })
        expect(events).toEqual([{ event: 'command.no-selection' }])
        expect(explicit.events).toEqual([{ event: 'command.no-selection' }])
    })

    it('logs when the site is excluded and the kernel declined', async () => {
        const { handler, events } = setup(async () => ({ opened: false, reason: 'disabled' }))
        await handler(TRANSLATE_SELECTION_COMMAND, { id: 3 })
        expect(events).toEqual([{ event: 'command.disabled' }])
    })

    it('only logs when the page has no kernel', async () => {
        const { handler, events } = setup(async () => { throw new KernelUnavailable('no-receiver') })
        await expect(handler(TRANSLATE_SELECTION_COMMAND, { id: 3 })).resolves.toBeUndefined()
        expect(events).toEqual([{ event: 'command.no-receiver', detail: 'no-receiver' }])
    })

    it('starts area recognition in card mode without asking the kernel', async () => {
        const entries: RegionCaptureEntry[] = []
        const events: DiagnosticEvent[] = []
        const calls: number[] = []
        const handler = createCommandHandler({ kernel: { openQuickUi: async (tabId) => { calls.push(tabId); return { opened: true } } }, log: (event) => events.push(event),
            captureRegion: async (entry) => { entries.push(entry); if (entry.tab?.id === 5) throw Object.assign(new Error('raw'), { reason: 'capture-unsupported' }) } })
        await handler(CAPTURE_REGION_COMMAND, { id: 3, windowId: 1, url: 'https://example.com/' })
        await handler(CAPTURE_REGION_COMMAND, { id: 5, windowId: 1, url: 'chrome://extensions/' })
        await handler(CAPTURE_REGION_COMMAND, undefined)
        expect(entries).toEqual([{ tab: { id: 3, windowId: 1, url: 'https://example.com/' }, mode: 'card' }, { tab: { id: 5, windowId: 1, url: 'chrome://extensions/' }, mode: 'card' }, { tab: undefined, mode: 'card' }])
        expect(events).toEqual([{ event: 'region-capture.failed', detail: 'capture-unsupported' }])
        expect(calls).toEqual([])
        expect(createCommandHandler({ kernel: { openQuickUi: async () => ({ opened: true }) }, log: () => undefined })(CAPTURE_REGION_COMMAND, { id: 3 })).toBeUndefined()
    })
})
