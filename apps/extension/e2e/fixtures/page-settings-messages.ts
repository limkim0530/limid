import type { Page } from '@playwright/test'
import { expect } from './extension'

export interface MessageFault { path: string; kind: 'missing' | 'value' | 'extra'; value?: unknown }
export interface PageSettingsEvidence {
    extensionId: string
    sendCounts: Record<string, number>
    settingsConnects: number
    settingsDisconnects: number
    translationStarts: number
    activePortIds: number[]
    capturedPortIds: number[]
    responses: { requestType: string; original: unknown; fault?: MessageFault }[]
    messages: { portId: number; original: unknown; fault?: MessageFault }[]
}

/** Serialized into the verified extension isolated world. All successful messages originate in the actual Worker. */
function installControl(extensionId: string): void {
    if (chrome.runtime.id !== extensionId) throw new Error('Incorrect content execution context')
    type Callback = (message: unknown, port?: chrome.runtime.Port) => void
    interface Owner {
        id: number
        port: chrome.runtime.Port
        messages: Map<Callback, Callback>
        disconnects: Map<() => void, () => void>
        projection?: unknown
        vocabulary?: unknown
    }
    interface Captured { id: number; messages: Callback[]; disconnects: (() => void)[]; projection?: unknown; vocabulary?: unknown }
    const scope = globalThis as typeof globalThis & { __limidE2E_PageSettings?: ReturnType<typeof controlValue> }
    const nativeSend = chrome.runtime.sendMessage
    const nativeConnect = chrome.runtime.connect
    const owners = new Set<Owner>()
    let captured: Captured[] = []
    let nextId = 0
    let restored = false
    let portFault: MessageFault | undefined
    const responseFaults: { requestType: string; fault: MessageFault }[] = []
    const sendCounts: Record<string, number> = {}
    const responses: PageSettingsEvidence['responses'] = []
    const messages: PageSettingsEvidence['messages'] = []
    let settingsConnects = 0
    let settingsDisconnects = 0
    let translationStarts = 0
    const monitoredTranslations: { port: chrome.runtime.Port; post: chrome.runtime.Port['postMessage'] }[] = []
    const isObject = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    const boundedPush = <T>(list: T[], item: T): void => { list.push(item); if (list.length > 4) list.shift() }
    const mutate = (raw: unknown, fault: MessageFault): unknown => {
        const copy: unknown = structuredClone(raw)
        if (!isObject(copy)) throw new Error('Expected an actual Worker object')
        const keys = fault.path.split('.')
        let target = copy
        for (const key of keys.slice(0, -1)) {
            const value = target[key]
            if (!isObject(value)) throw new Error('Expected an actual Worker nested object')
            target = value
        }
        const key = keys.at(-1)
        if (key === undefined) throw new Error('Missing fault field')
        if (fault.kind === 'missing') Reflect.deleteProperty(target, key)
        else target[key] = fault.value
        return copy
    }
    const forgetEmpty = (owner: Owner): void => {
        if (owner.messages.size === 0 && owner.disconnects.size === 0) owners.delete(owner)
    }
    const wrappedSend = ((...args: unknown[]): unknown => {
        const request = args[0]
        const type = isObject(request) && typeof request.type === 'string' ? request.type : undefined
        if (!restored && type && ['site-policy.get', 'settings.projection.get', 'options.open', 'vocabulary.lookup', 'vocabulary.collect', 'vocabulary.forget'].includes(type)) sendCounts[type] = (sendCounts[type] ?? 0) + 1
        const original: unknown = Reflect.apply(nativeSend, chrome.runtime, args)
        const index = responseFaults.findIndex((item) => item.requestType === type)
        const armed = index < 0 ? undefined : responseFaults.splice(index, 1)[0]
        if (!armed || restored) return original
        return Promise.resolve(original).then((reply: unknown) => {
            boundedPush(responses, { requestType: armed.requestType, original: structuredClone(reply), fault: armed.fault })
            return mutate(reply, armed.fault)
        })
    }) as typeof chrome.runtime.sendMessage
    const wrappedConnect = ((...args: unknown[]): chrome.runtime.Port => {
        const real: chrome.runtime.Port = Reflect.apply(nativeConnect, chrome.runtime, args) as chrome.runtime.Port
        const info = args.at(-1)
        const name = isObject(info) ? info.name : undefined
        if (name === 'translation.v1' && !restored) {
            const post = real.postMessage
            boundedPush(monitoredTranslations, { port: real, post })
            real.postMessage = (message: unknown): void => {
                if (!restored && isObject(message) && message.type === 'translation.start') translationStarts += 1
                post.call(real, message)
            }
            return real
        }
        if (name !== 'settings.v1' || restored) return real
        const id = ++nextId
        const ids = new Set([...owners].map((owner) => owner.id).concat(captured.map((item) => item.id), id))
        if (ids.size > 4) { real.disconnect(); throw new Error('Too many controlled settings owners') }
        settingsConnects += 1
        const owner: Owner = { id, port: real, messages: new Map(), disconnects: new Map() }
        owners.add(owner)
        const wrapped = {
            name: real.name,
            sender: real.sender,
            postMessage: (message: unknown) => { real.postMessage(message) },
            disconnect: () => { real.disconnect() },
            onMessage: {
                addListener(callback: Callback) {
                    const adapted: Callback = (raw, port) => {
                        if (!restored) {
                            if (isObject(raw) && raw.type === 'settings.projection') owner.projection = structuredClone(raw)
                            if (isObject(raw) && raw.type === 'vocabulary.changed') owner.vocabulary = structuredClone(raw)
                            boundedPush(messages, { portId: id, original: structuredClone(raw), ...(portFault === undefined ? {} : { fault: portFault }) })
                        }
                        callback(!restored && portFault && isObject(raw) && raw.type === 'settings.projection' ? mutate(raw, portFault) : raw, port)
                    }
                    owner.messages.set(callback, adapted)
                    real.onMessage.addListener(adapted)
                },
                removeListener(callback: Callback) {
                    const adapted = owner.messages.get(callback)
                    if (adapted) real.onMessage.removeListener(adapted)
                    owner.messages.delete(callback)
                    forgetEmpty(owner)
                },
                hasListener: (callback: Callback) => owner.messages.has(callback),
                hasListeners: () => owner.messages.size > 0,
            },
            onDisconnect: {
                addListener(callback: () => void) {
                    const adapted = (): void => { if (!restored) settingsDisconnects += 1; callback() }
                    owner.disconnects.set(callback, adapted)
                    real.onDisconnect.addListener(adapted)
                },
                removeListener(callback: () => void) {
                    const adapted = owner.disconnects.get(callback)
                    if (adapted) real.onDisconnect.removeListener(adapted)
                    owner.disconnects.delete(callback)
                    forgetEmpty(owner)
                },
                hasListener: (callback: () => void) => owner.disconnects.has(callback),
                hasListeners: () => owner.disconnects.size > 0,
            },
        } as unknown as chrome.runtime.Port
        return wrapped
    }) as typeof chrome.runtime.connect
    function controlValue() {
        return {
            armResponse(requestType: string, fault: MessageFault) {
                if (responseFaults.length >= 4) throw new Error('Too many response faults')
                responseFaults.push({ requestType, fault })
            },
            armPort(fault?: MessageFault) { portFault = fault },
            capture() {
                captured = [...owners].map((owner) => ({ id: owner.id, messages: [...owner.messages.keys()], disconnects: [...owner.disconnects.keys()], projection: owner.projection, vocabulary: owner.vocabulary }))
                if (captured.length > 4) throw new Error('Too many captured owners')
                return captured.map((item) => item.id)
            },
            fireCaptured(type: 'projection' | 'vocabulary' | 'disconnect', fault?: MessageFault) {
                for (const item of captured) {
                    if (type === 'disconnect') { for (const callback of item.disconnects) { callback(); callback() }; continue }
                    const raw = type === 'projection' ? item.projection : item.vocabulary
                    if (raw === undefined) continue
                    for (const callback of item.messages) callback(fault === undefined ? raw : mutate(raw, fault))
                }
            },
            state(): PageSettingsEvidence {
                return { extensionId, sendCounts: { ...sendCounts }, settingsConnects, settingsDisconnects, translationStarts,
                    activePortIds: [...owners].map((owner) => owner.id), capturedPortIds: captured.map((item) => item.id), responses: structuredClone(responses), messages: structuredClone(messages) }
            },
            restore() {
                restored = true
                portFault = undefined
                responseFaults.length = 0
                captured = []
                chrome.runtime.sendMessage = nativeSend
                chrome.runtime.connect = nativeConnect
                for (const item of monitoredTranslations) item.port.postMessage = item.post
                monitoredTranslations.length = 0
                responses.length = 0
                messages.length = 0
                delete scope.__limidE2E_PageSettings
                return { restoredSend: chrome.runtime.sendMessage === nativeSend, restoredConnect: chrome.runtime.connect === nativeConnect, controlAbsent: !('__limidE2E_PageSettings' in scope) }
            },
        }
    }
    scope.__limidE2E_PageSettings = controlValue()
    chrome.runtime.sendMessage = wrappedSend
    chrome.runtime.connect = wrappedConnect
    if (chrome.runtime.sendMessage !== wrappedSend || chrome.runtime.connect !== wrappedConnect) throw new Error('Chrome API decoration failed')
}

/** CDP keeps this test control outside the page main world and outside production entrypoints. */
export async function pageSettingsMessages(page: Page, extensionId: string) {
    const inspector = await page.context().newCDPSession(page)
    const worlds: { id: number }[] = []
    inspector.on('Runtime.executionContextCreated', (event: { context: { id: number } }) => { worlds.push(event.context) })
    await inspector.send('Runtime.enable')
    let worldId: number | undefined
    await expect.poll(async () => {
        for (const world of worlds) {
            const identity = await inspector.send('Runtime.evaluate', { expression: 'globalThis.chrome?.runtime?.id', contextId: world.id, returnByValue: true }) as { result: { value?: unknown } }
            if (identity.result.value === extensionId) { worldId = world.id; return true }
        }
        return false
    }).toBe(true)
    if (worldId === undefined) throw new Error('Content isolated world not found')
    const contextId = worldId
    const evaluate = async <T>(expression: string): Promise<T> => {
        const reply = await inspector.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: { text?: string } }
        if (reply.exceptionDetails) throw new Error('Isolated settings control failed: ' + (reply.exceptionDetails.text ?? 'exception'))
        return reply.result.value as T
    }
    await evaluate<undefined>('(' + installControl.toString() + ')(' + JSON.stringify(extensionId) + ')')
    const call = <T>(method: string, args: unknown[] = []) => evaluate<T>('globalThis.__limidE2E_PageSettings.' + method + '(...' + JSON.stringify(args) + ')')
    let restored = false
    return {
        inspector, worldId,
        armResponse: (requestType: string, fault: MessageFault) => call<undefined>('armResponse', [requestType, fault]),
        armPort: (fault?: MessageFault) => call<undefined>('armPort', fault === undefined ? [] : [fault]),
        capture: () => call<number[]>('capture'),
        fireCaptured: (type: 'projection' | 'vocabulary' | 'disconnect', fault?: MessageFault) => call<undefined>('fireCaptured', fault === undefined ? [type] : [type, fault]),
        state: () => call<PageSettingsEvidence>('state'),
        async restore() {
            if (restored) return
            const result = await call<{ restoredSend: boolean; restoredConnect: boolean; controlAbsent: boolean }>('restore')
            expect(result).toEqual({ restoredSend: true, restoredConnect: true, controlAbsent: true })
            restored = true
        },
        async dispose() {
            if (!page.isClosed()) {
                if (!restored) await this.restore()
                // Destroy this isolated test document: native listeners, queued events and reconnect timers end with it.
                await page.close()
            }
            try { await inspector.detach() } catch { /* target closed with this fixture page */ }
        },
    }
}
