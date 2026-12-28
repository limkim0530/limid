import { expect, type Frame, type Page, type Worker } from '@playwright/test'
import { withKernelWorld } from './frame-context'

type Method = 'getAllFrames' | 'getFrame'
/** `gateBefore` holds the call to Chrome, `gateAfter` holds the answer Chrome already gave. */
interface Mode { gateBefore?: boolean; gateAfter?: boolean; reject?: boolean }
export interface FrameHandoffEvidence {
    queries: { id: number; method: Method; nativeStartedAt?: number; returnedAt?: number; phase: string; documentId?: string | undefined; documentLifecycle?: string | undefined }[]
    handoffs: { tabId?: number | undefined; frameId?: number | undefined; documentId?: string | undefined }[]
    reads: number
    nativeQueries: number
    writes: { id?: string | undefined; phase: string }[]
    pending: number[]
}
interface Control {
    arm(method: Method, mode: Mode): void
    holdRead(): void
    rejectWrite(): void
    release(id: number): void
    state(): FrameHandoffEvidence
    session(): Promise<unknown>
    settle(): Promise<void>
    restore(): Promise<{ navigationRestored: boolean; storageRestored: boolean; pending: number; absent: boolean }>
}
export type FrameHandoffControl = { [K in keyof Control]: (...args: Parameters<Control[K]>) => Promise<Awaited<ReturnType<Control[K]>>> }
type Scope = typeof globalThis & { __limidE2E_FrameHandoff?: Control }

/** Test-only scheduling around the actual Chrome APIs. Native sender and metadata are never fabricated. */
function install(target: { tabId: number; frameId: number; windowId: number }): void {
    const scope = globalThis as Scope
    if (scope.__limidE2E_FrameHandoff) throw new Error('Frame handoff control already installed')
    const navigation = chrome.webNavigation, storage = chrome.storage.session
    const key = `workbench.window.${target.windowId}`
    const descriptors = [Object.getOwnPropertyDescriptor(navigation, 'getAllFrames'), Object.getOwnPropertyDescriptor(navigation, 'getFrame'), Object.getOwnPropertyDescriptor(storage, 'get'), Object.getOwnPropertyDescriptor(storage, 'set')]
    const nativeAll = navigation.getAllFrames, nativeFrame = navigation.getFrame
    const nativeGet = descriptors[2]!.value as typeof storage.get, nativeSet = descriptors[3]!.value as typeof storage.set
    const queries: FrameHandoffEvidence['queries'] = [], handoffs: FrameHandoffEvidence['handoffs'] = [], writes: FrameHandoffEvidence['writes'] = []
    const modes = new Map<Method, Mode>(), pending = new Map<number, () => void>(), running = new Set<Promise<unknown>>()
    let sequence = 0, reads = 0, nativeQueries = 0, holdRead = false, rejectWrite = false
    const gate = (id: number) => new Promise<void>(resolve => { pending.set(id, resolve) })
    const observe = (raw: unknown, sender: chrome.runtime.MessageSender): undefined => {
        if ((raw as { type?: string } | null)?.type === 'workbench.handoff') handoffs.push({ tabId: sender.tab?.id, frameId: sender.frameId, documentId: sender.documentId })
        return undefined
    }
    chrome.runtime.onMessage.addListener(observe)
    const query = (method: Method, native: typeof nativeAll | typeof nativeFrame) => (details: { tabId?: number; frameId?: number }): Promise<unknown> => {
        const applies = details.tabId === target.tabId && (method === 'getAllFrames' || details.frameId === target.frameId)
        if (applies) nativeQueries += 1
        const mode = applies ? modes.get(method) : undefined
        if (applies) modes.delete(method)
        if (!mode) {
            const operation = Reflect.apply(native, navigation, [details]) as Promise<unknown>
            if (applies) { running.add(operation); void operation.then(() => running.delete(operation), () => running.delete(operation)) }
            return operation
        }
        const entry: FrameHandoffEvidence['queries'][number] = { id: ++sequence, method, phase: mode.gateBefore ? 'held' : 'native' }
        queries.push(entry)
        const operation = (async () => {
            try {
                if (mode.gateBefore) await gate(entry.id)
                entry.nativeStartedAt = Date.now(); entry.phase = 'native'
                const value: unknown = await Reflect.apply(native, navigation, [details])
                if (method === 'getFrame' && value && typeof value === 'object') {
                    const metadata = value as { documentId?: string; documentLifecycle?: string }
                    entry.documentId = metadata.documentId; entry.documentLifecycle = metadata.documentLifecycle
                }
                if (mode.gateAfter) { entry.phase = 'answered'; await gate(entry.id) }
                if (mode.reject) throw new Error('Controlled private frame API failure')
                entry.phase = 'returned'; entry.returnedAt = Date.now()
                return value
            } catch (error) { entry.phase = 'rejected'; entry.returnedAt = Date.now(); throw error }
        })()
        running.add(operation)
        void operation.then(() => running.delete(operation), () => running.delete(operation))
        return operation
    }
    Object.defineProperty(navigation, 'getAllFrames', { ...descriptors[0], value: query('getAllFrames', nativeAll) })
    Object.defineProperty(navigation, 'getFrame', { ...descriptors[1], value: query('getFrame', nativeFrame) })
    Object.defineProperty(storage, 'get', { ...descriptors[2], value: async (details: unknown) => {
        const value: unknown = await Reflect.apply(nativeGet, storage, [details])
        if (details === key) {
            reads += 1
            if (holdRead) { holdRead = false; await gate(++sequence) }
        }
        return value
    } })
    Object.defineProperty(storage, 'set', { ...descriptors[3], value: async (items: Record<string, unknown>) => {
        const session = items[key] as { pending?: { id?: string } } | undefined
        if (!session) return Reflect.apply(nativeSet, storage, [items]) as Promise<void>
        const entry = { id: session.pending?.id, phase: 'started' }; writes.push(entry)
        if (rejectWrite) { rejectWrite = false; entry.phase = 'rejected'; throw new Error('Controlled private session write failure') }
        await Reflect.apply(nativeSet, storage, [items]); entry.phase = 'stored'
    } })
    const restoreProperty = (object: object, name: string, descriptor: PropertyDescriptor | undefined) => {
        if (descriptor) Object.defineProperty(object, name, descriptor)
        else Reflect.deleteProperty(object, name)
    }
    scope.__limidE2E_FrameHandoff = {
        arm(method, mode) { if (modes.has(method)) throw new Error('Frame query already armed'); modes.set(method, mode) },
        holdRead() { holdRead = true }, rejectWrite() { rejectWrite = true },
        release(id) { const resolve = pending.get(id); if (!resolve) throw new Error('No held frame operation'); pending.delete(id); resolve() },
        state: () => structuredClone({ queries, handoffs, reads, nativeQueries, writes, pending: [...pending.keys()] }),
        session: async () => { const value = await Reflect.apply(nativeGet, storage, [key]) as Record<string, unknown>; return value[key] },
        async settle() { await Promise.allSettled([...running]) },
        async restore() {
            restoreProperty(navigation, 'getAllFrames', descriptors[0]); restoreProperty(navigation, 'getFrame', descriptors[1])
            restoreProperty(storage, 'get', descriptors[2]); restoreProperty(storage, 'set', descriptors[3])
            chrome.runtime.onMessage.removeListener(observe)
            modes.clear(); holdRead = false; rejectWrite = false
            for (const resolve of pending.values()) resolve()
            pending.clear()
            await Promise.allSettled([...running])
            delete scope.__limidE2E_FrameHandoff
            return { navigationRestored: navigation.getAllFrames === nativeAll && navigation.getFrame === nativeFrame, storageRestored: storage.get === nativeGet && storage.set === nativeSet, pending: pending.size, absent: !scope.__limidE2E_FrameHandoff }
        },
    }
}

export async function installFrameHandoffControl(worker: Worker, target: { tabId: number; frameId: number; windowId: number }): Promise<FrameHandoffControl> {
    await worker.evaluate(install, target)
    const call = (name: keyof Control, args: unknown[] = []): Promise<unknown> => worker.evaluate(async ({ name, args }) => {
        const control = (globalThis as Scope).__limidE2E_FrameHandoff
        if (!control) throw new Error('Frame handoff control missing')
        return Reflect.apply(control[name].bind(control), control, args) as unknown
    }, { name, args })
    let restored = false
    return {
        arm: (method, mode) => call('arm', [method, mode]) as Promise<void>,
        holdRead: () => call('holdRead') as Promise<void>,
        rejectWrite: () => call('rejectWrite') as Promise<void>,
        release: id => call('release', [id]) as Promise<void>,
        state: () => call('state') as Promise<FrameHandoffEvidence>,
        session: () => call('session'),
        settle: () => call('settle') as Promise<void>,
        async restore() {
            if (restored) return { navigationRestored: true, storageRestored: true, pending: 0, absent: true }
            const result = await call('restore') as Awaited<ReturnType<Control['restore']>>
            expect(result).toEqual({ navigationRestored: true, storageRestored: true, pending: 0, absent: true })
            restored = true
            return result
        },
    }
}

interface ReplyScope {
    __limidE2E_FrameHandoffReply?: {
        state(): { pending: boolean; response: unknown }
        release(): void
        restore(): { sendRestored: boolean; pending: boolean; absent: boolean }
    }
}

function installHandoffReply(): void {
    const scope = globalThis as typeof globalThis & ReplyScope
    if (scope.__limidE2E_FrameHandoffReply) throw new Error('Handoff reply control already installed')
    const descriptor = Object.getOwnPropertyDescriptor(chrome.runtime, 'sendMessage'), native = chrome.runtime.sendMessage
    let armed = true, restored = false, response: unknown, pending: (() => void) | undefined
    chrome.runtime.sendMessage = ((...args: unknown[]): unknown => {
        const held = armed && (args[0] as { type?: string } | null)?.type === 'workbench.handoff'
        if (held) armed = false
        const actual: unknown = Reflect.apply(native, chrome.runtime, args)
        if (!held) return actual
        return Promise.resolve(actual).then(raw => {
            if (restored) return raw
            response = structuredClone(raw)
            return new Promise<unknown>(resolve => { pending = () => { pending = undefined; resolve(raw) } })
        })
    }) as typeof chrome.runtime.sendMessage
    scope.__limidE2E_FrameHandoffReply = {
        state: () => ({ pending: pending !== undefined, response: structuredClone(response) }),
        release() { if (!pending) throw new Error('No held native handoff reply'); pending() },
        restore() {
            restored = true
            if (descriptor) Object.defineProperty(chrome.runtime, 'sendMessage', descriptor)
            else Reflect.deleteProperty(chrome.runtime, 'sendMessage')
            pending?.()
            delete scope.__limidE2E_FrameHandoffReply
            return { sendRestored: chrome.runtime.sendMessage === native, pending: pending !== undefined, absent: !('__limidE2E_FrameHandoffReply' in scope) }
        },
    }
}

/** Hold only delivery of a real reply; the native gesture, frame check and storage write run normally. */
export async function holdFrameHandoffReply(page: Page, frame: Frame, extensionId: string) {
    const evaluate = <T,>(expression: string): Promise<T> => withKernelWorld(page, frame, extensionId, async (inspector, contextId) => {
        const reply = await inspector.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true })
        if (reply.exceptionDetails) throw new Error('Handoff reply control failed: ' + (reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text))
        return reply.result.value as T
    })
    await evaluate<undefined>('(' + installHandoffReply.toString() + ')()')
    const call = <T,>(method: 'state' | 'release' | 'restore') => evaluate<T>('globalThis.__limidE2E_FrameHandoffReply.' + method + '()')
    let restored = false
    return {
        state: () => call<{ pending: boolean; response: unknown }>('state'),
        release: () => call<undefined>('release'),
        async restore() {
            if (restored) return
            expect(await call('restore')).toEqual({ sendRestored: true, pending: false, absent: true })
            restored = true
        },
    }
}
