import { MAX_TRANSLATION_TEXT_CODE_POINTS, kernelResponseV1Schema } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createKernelMessageHandler, KERNEL_SELECTION_LIMIT } from './kernel-message-handler'
import type { SelectionSnapshot } from './selection-snapshot'

const rect = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }
const snapshot = (text: string): SelectionSnapshot => ({ text, rect, capturedAt: 1 })
const worker = { id: 'ext-1' }

function setup(selection: SelectionSnapshot | undefined, options: { enabled?: boolean; focused?: boolean } = {}) {
    const openQuickUi = vi.fn(async () => undefined)
    const refreshPolicy = vi.fn()
    const refreshContext = vi.fn()
    const handler = createKernelMessageHandler({ extensionId: 'ext-1', getSelection: () => selection, openQuickUi, isEnabled: () => options.enabled ?? true, isFocusedLeaf: () => options.focused ?? true, refreshContext, refreshPolicy })
    const responses: unknown[] = []
    const send = (message: unknown, sender: { id?: string; tab?: unknown }) => handler(message, sender, (response) => responses.push(response))
    return { send, responses, openQuickUi, refreshPolicy, refreshContext }
}

describe('createKernelMessageHandler', () => {
    it('keeps the local limit equal to the contract constant', () => {
        expect(KERNEL_SELECTION_LIMIT).toBe(MAX_TRANSLATION_TEXT_CODE_POINTS)
    })

    it('ignores senders that are not the worker and non-kernel shapes', () => {
        const { send, responses, openQuickUi } = setup(snapshot('hi'))
        expect(send({ version: 1, type: 'selection.get' }, { id: 'other' })).toBe(false)
        expect(send({ version: 1, type: 'selection.get' }, { id: 'ext-1', tab: { id: 3 } })).toBe(false)
        expect(send({ version: 1, type: 'settings.projection.get' }, worker)).toBe(false)
        expect(send({ version: 2, type: 'selection.get' }, worker)).toBe(false)
        expect(send('selection.get', worker)).toBe(false)
        expect(responses).toEqual([])
        expect(openQuickUi).not.toHaveBeenCalled()
    })

    it('returns the live selection with line breaks and a truncation flag', () => {
        const { send, responses } = setup(snapshot('Line one\nLine two'))
        send({ version: 1, type: 'selection.get' }, worker)
        expect(responses).toEqual([{ version: 1, type: 'selection', payload: { text: 'Line one\nLine two', truncated: false } }])
        expect(kernelResponseV1Schema.safeParse(responses[0]).success).toBe(true)
    })

    it('truncates by code points and reports it', () => {
        const { send, responses } = setup(snapshot('😀'.repeat(KERNEL_SELECTION_LIMIT + 5)))
        send({ version: 1, type: 'selection.get' }, worker)
        const reply = kernelResponseV1Schema.parse(responses[0])
        if (reply.type !== 'selection') throw new Error('wrong reply')
        expect(reply.payload.truncated).toBe(true)
        expect(Array.from(reply.payload.text ?? '')).toHaveLength(KERNEL_SELECTION_LIMIT)
    })

    it('replies without text when nothing is selected', () => {
        const { send, responses } = setup(undefined)
        send({ version: 1, type: 'selection.get' }, worker)
        expect(responses).toEqual([{ version: 1, type: 'selection', payload: { truncated: false } }])
    })

    it('opens the Quick UI for the live selection and replies opened: true', () => {
        const selected = snapshot('word')
        const { send, responses, openQuickUi } = setup(selected)
        send({ version: 1, type: 'quick-ui.open' }, worker)
        expect(openQuickUi).toHaveBeenCalledWith(selected)
        expect(responses).toEqual([{ version: 1, type: 'quick-ui.opened', payload: { opened: true } }])
    })

    it('replies opened: false with a reason and does not open without a selection', () => {
        const { send, responses, openQuickUi } = setup(undefined)
        send({ version: 1, type: 'quick-ui.open' }, worker)
        expect(openQuickUi).not.toHaveBeenCalled()
        expect(responses).toEqual([{ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'no-selection' } }])
        expect(kernelResponseV1Schema.safeParse(responses[0]).success).toBe(true)
    })

    it('declines quick-ui.open while the site is excluded but still answers selection.get', () => {
        const selected = snapshot('word')
        const { send, responses, openQuickUi } = setup(selected, { enabled: false })
        send({ version: 1, type: 'quick-ui.open' }, worker)
        expect(openQuickUi).not.toHaveBeenCalled()
        expect(responses).toEqual([{ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'disabled' } }])
        expect(kernelResponseV1Schema.safeParse(responses[0]).success).toBe(true)
        send({ version: 1, type: 'selection.get' }, worker)
        expect(responses[1]).toEqual({ version: 1, type: 'selection', payload: { text: 'word', truncated: false } })
    })

    it('acknowledges site-policy.refresh from the worker and asks again; other senders are ignored', () => {
        const { send, responses, refreshPolicy } = setup(undefined)
        expect(send({ version: 1, type: 'site-policy.refresh' }, { id: 'other' })).toBe(false)
        expect(send({ version: 1, type: 'site-policy.refresh' }, { id: 'ext-1', tab: { id: 3 } })).toBe(false)
        expect(refreshPolicy).not.toHaveBeenCalled()
        expect(responses).toEqual([])
        send({ version: 1, type: 'site-policy.refresh' }, worker)
        expect(responses).toEqual([{ version: 1, type: 'site-policy.refreshed' }])
        expect(refreshPolicy).toHaveBeenCalledTimes(1)
        expect(kernelResponseV1Schema.safeParse(responses[0]).success).toBe(true)
    })
})


describe('focused leaf protocol', () => {
    it('keeps nonfocused/ancestor documents silent and reads no old selection', () => {
        const t = setup(snapshot('old parent text'), { focused: false })
        t.send({ version: 1, type: 'quick-ui.open-focused' }, worker)
        expect(t.responses).toEqual([])
        expect(t.openQuickUi).not.toHaveBeenCalled()
    })
    it.each([['disabled', snapshot('text'), false], ['no-selection', undefined, true]] as const)('lets only the focused leaf answer %s without a sibling fallback', (reason, selection, enabled) => {
        const t = setup(selection, { focused: true, enabled })
        t.send({ version: 1, type: 'quick-ui.open-focused' }, worker)
        expect(t.responses).toEqual([{ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason } }])
        expect(t.openQuickUi).not.toHaveBeenCalled()
    })
    it('suspends context synchronously before acknowledgement and rejects payload-bearing instructions', () => {
        const t = setup(snapshot('text'))
        t.send({ version: 1, type: 'site-context.refresh' }, worker)
        expect(t.refreshContext).toHaveBeenCalledOnce()
        expect(t.responses).toEqual([{ version: 1, type: 'site-policy.refreshed' }])
        t.send({ version: 1, type: 'quick-ui.open-focused', payload: { text: 'foreign' } }, worker)
        expect(t.openQuickUi).not.toHaveBeenCalled()
    })
})
