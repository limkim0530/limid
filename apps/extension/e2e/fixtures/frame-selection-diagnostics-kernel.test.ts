import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { CDPSession, Frame, Page } from '@playwright/test'
import { openFrameKernelReadOnly } from './frame-context'

function setup({ separate = false, ambiguousFrame = false, ambiguousWorld = false, missingUniqueId = false } = {}) {
    const emitter = new EventEmitter(), frameId = 'original-blank-frame', url = 'http://127.0.0.1:12345/frames#frame-blank'
    const blankRow = { id: frameId, loaderId: 'original-loader', name: 'frame-blank', url: url.split('#')[0], urlFragment: '#frame-blank' }
    let documentRetired = false
    const send = vi.fn(async (method: string, parameters?: { contextId?: number; uniqueContextId?: string; expression?: string; objectId?: string; objectGroup?: string; functionDeclaration?: string }) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'root-frame', url: url.split('#')[0] }, childFrames: [{ frame: blankRow }, ...(ambiguousFrame ? [{ frame: blankRow }] : [])] } }
        if (method === 'Runtime.enable') {
            emitter.emit('Runtime.executionContextCreated', { context: { id: 10, uniqueId: 'page-world', auxData: { frameId } } })
            emitter.emit('Runtime.executionContextCreated', { context: { id: 11, ...(missingUniqueId ? {} : { uniqueId: 'original-kernel-world' }), auxData: { frameId } } })
            emitter.emit('Runtime.executionContextCreated', { context: { id: 99, uniqueId: 'other-frame-world', auxData: { frameId: 'other-frame' } } })
            if (ambiguousWorld) emitter.emit('Runtime.executionContextCreated', { context: { id: 12, uniqueId: 'ambiguous-kernel-world', auxData: { frameId } } })
            return {}
        }
        if (method === 'Runtime.evaluate') return { result: parameters?.uniqueContextId === 'original-kernel-world' || ambiguousWorld && parameters?.uniqueContextId === 'ambiguous-kernel-world' ? { type: 'function', objectId: 'original-private-probe' } : { type: 'object', value: null } }
        if (method === 'Runtime.callFunctionOn') return { result: { value: documentRetired ? { current: false, ready: null, enabled: null } : { current: true, ready: true, enabled: true } } }
        if (method === 'Runtime.releaseObjectGroup') return {}
        throw new Error('Unexpected diagnostic protocol operation: ' + method)
    })
    const detach = vi.fn(async () => undefined), session = Object.assign(emitter, { send, detach }) as unknown as CDPSession
    const main = { url: () => url.split('#')[0], name: () => '', parentFrame: () => null } as unknown as Frame
    const frame = { url: () => url, name: () => 'frame-blank', parentFrame: () => main } as unknown as Frame
    const newCDPSession = vi.fn(async (owner: unknown) => {
        if (!separate && owner === frame) throw new Error('This frame does not have a separate CDP session')
        return session
    })
    const page = { mainFrame: () => main, context: () => ({ newCDPSession }) } as unknown as Page
    return { page, frame, emitter, send, detach, newCDPSession, replaceDocument: () => { documentRetired = true } }
}

describe('exact existing Kernel diagnostic reader', () => {
    it.each([false, true])('uses the original owning session and unique frame/world with separate=%s', async separate => {
        const fake = setup({ separate }), reader = await openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id')
        expect(reader.metadata).toEqual({ frameId: 'original-blank-frame', loaderId: 'original-loader', contextId: 11, contextUniqueId: 'original-kernel-world' })
        expect(reader.initial).toEqual({ status: 'readable', ready: true, enabled: true, reason: null })
        expect(await reader.read()).toEqual(reader.initial)
        expect(fake.newCDPSession.mock.calls.map(call => call[0])).toEqual(separate ? [fake.frame] : [fake.frame, fake.page])
        expect(fake.send.mock.calls.map(call => call[0])).toEqual(['Page.getFrameTree', 'Runtime.enable', 'Runtime.evaluate', 'Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.callFunctionOn'])
        expect(fake.send.mock.calls.filter(call => call[0] === 'Runtime.evaluate').every(call => call[1]?.contextId === undefined && !!call[1]?.uniqueContextId)).toBe(true)
        expect(fake.send.mock.calls.every(call => !call[1]?.expression?.includes('sendMessage'))).toBe(true)
        await reader.dispose(); await reader.dispose(); expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it.each(['frame', 'world'] as const)('rejects an ambiguous %s instead of selecting first', async ambiguity => {
        const fake = setup({ ambiguousFrame: ambiguity === 'frame', ambiguousWorld: ambiguity === 'world' })
        await expect(openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id')).rejects.toThrow(ambiguity === 'frame' ? 'not uniquely present' : 'not uniquely readable')
        expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it.each(['Runtime.executionContextDestroyed', 'Runtime.executionContextsCleared'] as const)('does not adopt a same-frame or same-ID replacement after %s', async event => {
        const fake = setup(), reader = await openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id'), calls = fake.send.mock.calls.length
        fake.emitter.emit(event, { executionContextId: 11 })
        fake.emitter.emit('Runtime.executionContextCreated', { context: { id: 11, uniqueId: 'new-kernel-world', auxData: { frameId: 'original-blank-frame' } } })
        expect(await reader.read()).toEqual({ status: 'unavailable', ready: null, enabled: null, reason: 'original-kernel-context-retired' })
        expect(fake.send).toHaveBeenCalledTimes(calls); expect(reader.metadata.contextUniqueId).toBe('original-kernel-world')
        await reader.dispose(); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('rejects a read that returns after its original context was destroyed', async () => {
        const fake = setup(), reader = await openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id')
        let release: ((value: { result: { value: { current: boolean; ready: boolean; enabled: boolean } } }) => void) | undefined
        fake.send.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
        const pending = reader.read(); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
        fake.emitter.emit('Runtime.executionContextDestroyed', { executionContextId: 11 })
        release!({ result: { value: { current: true, ready: true, enabled: true } } })
        expect(await pending).toMatchObject({ status: 'unavailable', reason: 'original-kernel-context-retired-during-read' })
        await reader.dispose(); expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('rejects initialization that crosses the original document retirement, without reading a new world', async () => {
        const fake = setup(), send = fake.send.getMockImplementation()!
        let active = true
        fake.send.mockImplementation(async (method, parameters) => { const result = await send(method, parameters); if (method === 'Runtime.enable') active = false; return result })
        await expect(openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id', () => active)).rejects.toThrow('Original diagnostic document retired')
        expect(fake.send.mock.calls.some(call => call[0] === 'Runtime.evaluate' || call[0] === 'Runtime.callFunctionOn')).toBe(false)
        expect(fake.detach).toHaveBeenCalledTimes(1); expect(fake.emitter.eventNames()).toEqual([])
    })

    it('does not fall back to a reusable numeric context ID when unique identity is absent', async () => {
        const fake = setup({ missingUniqueId: true })
        await expect(openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id')).rejects.toThrow('not uniquely readable')
        expect(fake.send.mock.calls.every(call => call[1]?.contextId === undefined)).toBe(true)
        expect(fake.detach).toHaveBeenCalledTimes(1)
    })

    it('keeps same-realm document replacement unavailable through its original private probe', async () => {
        const fake = setup(), reader = await openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id')
        fake.replaceDocument()
        expect(await reader.read()).toEqual({ status: 'unavailable', ready: null, enabled: null, reason: 'original-kernel-document-retired' })
        expect(reader.metadata.contextUniqueId).toBe('original-kernel-world')
        await reader.dispose(); expect(fake.send.mock.calls.filter(call => call[0] === 'Runtime.releaseObjectGroup')).toHaveLength(1)
    })

    it('reports release and detach failures separately while retaining the original installation error', async () => {
        const fake = setup({ ambiguousFrame: true }), send = fake.send.getMockImplementation()!, failures: string[] = []
        fake.send.mockImplementation(async (method, parameters) => { if (method === 'Runtime.releaseObjectGroup') throw new Error('controlled release failure'); return send(method, parameters) })
        fake.detach.mockRejectedValue(new Error('controlled detach failure'))
        await expect(openFrameKernelReadOnly(fake.page, fake.frame, 'extension-id', () => true, stage => { failures.push(stage) })).rejects.toThrow('not uniquely present')
        expect(failures).toEqual(['object-release', 'detach']); expect(fake.emitter.eventNames()).toEqual([])
    })
})
