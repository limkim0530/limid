import type { Page } from '@playwright/test'
import { expect } from './extension'

export interface QuickSettingsOrderEvidence {
    extensionId: string
    sendCounts: Record<string, number>
    translationInputs: unknown[]
    settingsConnects: number
    settingsDisconnects: number
    activePorts: number[]
    capturedPorts: number[]
    pendingGets: number[]
    responses: { id: number; request: unknown; original: unknown; outcome?: string }[]
    messages: { portId: number; original: unknown; heldInitial: boolean }[]
    speech: { text: string; lang: string; rate: number; voice: string | null }[]
}

/** Decorates actual Chrome calls in the verified isolated world; it never manufactures a successful settings reply. */
function installOrder(extensionId: string): void {
    if (chrome.runtime.id !== extensionId) throw new Error('Incorrect extension isolated world')
    type Callback = (raw: unknown, port?: chrome.runtime.Port) => void
    interface Owner {
        id: number
        real: chrome.runtime.Port
        messages: Map<Callback, Callback>
        disconnects: Map<() => void, () => void>
        initialSeen: boolean
        initial?: unknown
        latest?: unknown
    }
    interface Pending { id: number; original: unknown; resolve: (raw: unknown) => void; reject: (reason: Error) => void }
    const scope = globalThis as typeof globalThis & { __limidE2E_QuickSettingsOrder?: ReturnType<typeof controlValue> }
    const originalSend = chrome.runtime.sendMessage
    const originalConnect = chrome.runtime.connect
    const speechDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'speechSynthesis')
    const utteranceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'SpeechSynthesisUtterance')
    const owners = new Set<Owner>()
    const pending = new Map<number, Pending>()
    const responses: QuickSettingsOrderEvidence['responses'] = []
    const messages: QuickSettingsOrderEvidence['messages'] = []
    const translationInputs: unknown[] = []
    const speech: QuickSettingsOrderEvidence['speech'] = []
    const sendCounts: Record<string, number> = {}
    let captured: { id: number; callbacks: Callback[]; projection?: unknown }[] = []
    let armedGets = 0
    let holdInitials = false
    let nextGet = 0
    let nextPort = 0
    let settingsConnects = 0
    let settingsDisconnects = 0
    let restored = false
    const translations: { port: chrome.runtime.Port; post: chrome.runtime.Port['postMessage'] }[] = []
    const object = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    const push = <T>(list: T[], value: T): void => { list.push(value); if (list.length > 4) list.shift() }
    const removeEmpty = (owner: Owner): void => { if (!owner.messages.size && !owner.disconnects.size) owners.delete(owner) }

    chrome.runtime.sendMessage = ((...args: unknown[]): unknown => {
        const request = args[0]
        const type = object(request) && typeof request.type === 'string' ? request.type : undefined
        if (type && !restored) sendCounts[type] = (sendCounts[type] ?? 0) + 1
        const actual: unknown = Reflect.apply(originalSend, chrome.runtime, args)
        if (type !== 'settings.projection.get' || restored) return actual
        const id = ++nextGet
        const held = armedGets > 0
        if (held) armedGets -= 1
        return Promise.resolve(actual).then((raw: unknown) => {
            if (restored) return raw
            push(responses, { id, request: structuredClone(request), original: structuredClone(raw) })
            if (!held) return raw
            if (pending.size >= 4) throw new Error('Too many held settings gets')
            return new Promise<unknown>((resolve, reject) => { pending.set(id, { id, original: raw, resolve, reject }) })
        })
    }) as typeof chrome.runtime.sendMessage

    chrome.runtime.connect = (...args: unknown[]): chrome.runtime.Port => {
        const real = Reflect.apply(originalConnect, chrome.runtime, args) as chrome.runtime.Port
        const info = args.at(-1)
        const name = object(info) ? info.name : undefined
        if (name === 'translation.v1' && !restored) {
            const post = real.postMessage
            push(translations, { port: real, post })
            real.postMessage = (raw: unknown): void => {
                if (!restored && object(raw) && raw.type === 'translation.start') push(translationInputs, structuredClone(raw.payload))
                post.call(real, raw)
            }
            return real
        }
        if (name !== 'settings.v1' || restored) return real
        const id = ++nextPort
        const ids = new Set([...owners].map((owner) => owner.id).concat(captured.map((owner) => owner.id), id))
        if (ids.size > 4) { real.disconnect(); throw new Error('Too many settings Port owners') }
        settingsConnects += 1
        const owner: Owner = { id, real, initialSeen: false, messages: new Map(), disconnects: new Map() }
        owners.add(owner)
        return {
            name: real.name, sender: real.sender,
            postMessage: (raw: unknown) => { real.postMessage(raw) },
            disconnect: () => { real.disconnect() },
            onMessage: {
                addListener(callback: Callback) {
                    const adapted: Callback = (raw, port) => {
                        if (restored) { callback(raw, port); return }
                        const isProjection = object(raw) && raw.type === 'settings.projection'
                        const heldInitial = isProjection && !owner.initialSeen && holdInitials
                        if (isProjection) {
                            owner.initialSeen = true
                            owner.latest = structuredClone(raw)
                            if (heldInitial) owner.initial = structuredClone(raw)
                        }
                        push(messages, { portId: id, original: structuredClone(raw), heldInitial })
                        if (!heldInitial) callback(raw, port)
                    }
                    owner.messages.set(callback, adapted); real.onMessage.addListener(adapted)
                },
                removeListener(callback: Callback) { const adapted = owner.messages.get(callback); if (adapted) real.onMessage.removeListener(adapted); owner.messages.delete(callback); removeEmpty(owner) },
                hasListener: (callback: Callback) => owner.messages.has(callback), hasListeners: () => owner.messages.size > 0,
            },
            onDisconnect: {
                addListener(callback: () => void) { const adapted = (): void => { if (!restored) settingsDisconnects += 1; callback() }; owner.disconnects.set(callback, adapted); real.onDisconnect.addListener(adapted) },
                removeListener(callback: () => void) { const adapted = owner.disconnects.get(callback); if (adapted) real.onDisconnect.removeListener(adapted); owner.disconnects.delete(callback); removeEmpty(owner) },
                hasListener: (callback: () => void) => owner.disconnects.has(callback), hasListeners: () => owner.disconnects.size > 0,
            },
        } as unknown as chrome.runtime.Port
    }

    // Parameter-only speech observation in this test world; these voices do not claim actual audio playback.
    class Utterance {
        text: string
        lang = ''
        rate = 1
        voice: { voiceURI: string } | null = null
        onend: (() => void) | null = null
        onerror: (() => void) | null = null
        constructor(text = '') { this.text = text }
    }
    const synthesis = {
        speaking: false, paused: false, pending: false,
        getVoices: () => ['old-voice', 'new-voice'].map((voiceURI) => ({ voiceURI, name: voiceURI, lang: 'zh-CN', localService: true, default: voiceURI === 'old-voice' })),
        speak: (utterance: Utterance) => { push(speech, { text: utterance.text, lang: utterance.lang, rate: utterance.rate, voice: utterance.voice?.voiceURI ?? null }); queueMicrotask(() => { utterance.onend?.() }) },
        cancel: () => undefined, pause: () => undefined, resume: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined,
    }
    Object.defineProperty(globalThis, 'speechSynthesis', { configurable: true, value: synthesis })
    Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', { configurable: true, value: Utterance })

    function controlValue() {
        return {
            holdGets(count = 1) { if (count < 1 || count > 4 || armedGets + pending.size + count > 4) throw new Error('Get hold limit'); armedGets += count },
            holdInitialPorts() { holdInitials = true },
            discardInitialPorts() { let count = 0; holdInitials = false; for (const owner of owners) { if (owner.initial !== undefined) count += 1; owner.initial = undefined }; return count },
            release(id: number, outcome: 'success' | 'failure' | 'invalid' = 'success') {
                const read = pending.get(id)
                if (!read) throw new Error('Get is not pending')
                pending.delete(id)
                const record = responses.find((item) => item.id === id)
                if (record) record.outcome = outcome
                if (outcome === 'failure') read.reject(new Error('Controlled late transport rejection'))
                else if (outcome === 'invalid') {
                    const raw: unknown = structuredClone(read.original)
                    if (!object(raw) || !object(raw.payload)) throw new Error('Expected an actual projection reply')
                    Reflect.deleteProperty(raw.payload, 'speech'); read.resolve(raw)
                } else read.resolve(read.original)
            },
            repeatCurrent() { for (const owner of owners) if (owner.latest !== undefined) for (const callback of owner.messages.keys()) callback(structuredClone(owner.latest)) },
            capture() { captured = [...owners].map((owner) => ({ id: owner.id, callbacks: [...owner.messages.keys()], projection: owner.latest })); return captured.map((owner) => owner.id) },
            fireCaptured() { for (const owner of captured) if (owner.projection !== undefined) for (const callback of owner.callbacks) callback(structuredClone(owner.projection)) },
            clearCaptured() { captured = [] },
            disconnect() { for (const owner of [...owners]) owner.real.disconnect() },
            state(): QuickSettingsOrderEvidence { return { extensionId, sendCounts: { ...sendCounts }, translationInputs: structuredClone(translationInputs), settingsConnects, settingsDisconnects, activePorts: [...owners].map((owner) => owner.id), capturedPorts: captured.map((owner) => owner.id), pendingGets: [...pending.keys()], responses: structuredClone(responses), messages: structuredClone(messages), speech: structuredClone(speech) } },
            restore() {
                restored = true
                for (const read of pending.values()) read.resolve(read.original)
                pending.clear(); captured = []; armedGets = 0; holdInitials = false
                for (const owner of owners) owner.initial = undefined
                chrome.runtime.sendMessage = originalSend; chrome.runtime.connect = originalConnect
                for (const translation of translations) translation.port.postMessage = translation.post
                if (speechDescriptor) Object.defineProperty(globalThis, 'speechSynthesis', speechDescriptor); else Reflect.deleteProperty(globalThis, 'speechSynthesis')
                if (utteranceDescriptor) Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', utteranceDescriptor); else Reflect.deleteProperty(globalThis, 'SpeechSynthesisUtterance')
                delete scope.__limidE2E_QuickSettingsOrder
                return { sendRestored: chrome.runtime.sendMessage === originalSend, connectRestored: chrome.runtime.connect === originalConnect, pending: pending.size, absent: !('__limidE2E_QuickSettingsOrder' in scope) }
            },
        }
    }
    scope.__limidE2E_QuickSettingsOrder = controlValue()
}

export async function quickSettingsOrder(page: Page, extensionId: string) {
    const inspector = await page.context().newCDPSession(page)
    const worlds: { id: number }[] = []
    inspector.on('Runtime.executionContextCreated', (event: { context: { id: number } }) => { worlds.push(event.context) })
    await inspector.send('Runtime.enable')
    let worldId: number | undefined
    await expect.poll(async () => {
        for (const world of worlds) {
            const response = await inspector.send('Runtime.evaluate', { expression: 'globalThis.chrome?.runtime?.id', contextId: world.id, returnByValue: true }) as { result: { value?: unknown } }
            if (response.result.value === extensionId) { worldId = world.id; return true }
        }
        return false
    }).toBe(true)
    if (worldId === undefined) throw new Error('Extension isolated world missing')
    const contextId = worldId
    const evaluate = async <T>(expression: string): Promise<T> => {
        const reply = await inspector.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: { text?: string } }
        if (reply.exceptionDetails) throw new Error('Isolated ordering control failed: ' + (reply.exceptionDetails.text ?? 'exception'))
        return reply.result.value as T
    }
    await evaluate<undefined>('(' + installOrder.toString() + ')(' + JSON.stringify(extensionId) + ')')
    const call = <T>(method: string, args: unknown[] = []) => evaluate<T>('globalThis.__limidE2E_QuickSettingsOrder.' + method + '(...' + JSON.stringify(args) + ')')
    let restored = false
    return {
        worldId,
        holdGets: (count = 1) => call<undefined>('holdGets', [count]),
        holdInitialPorts: () => call<undefined>('holdInitialPorts'), discardInitialPorts: () => call<number>('discardInitialPorts'),
        release: (id: number, outcome: 'success' | 'failure' | 'invalid' = 'success') => call<undefined>('release', [id, outcome]),
        repeatCurrent: () => call<undefined>('repeatCurrent'), capture: () => call<number[]>('capture'), fireCaptured: () => call<undefined>('fireCaptured'), clearCaptured: () => call<undefined>('clearCaptured'), disconnect: () => call<undefined>('disconnect'),
        state: () => call<QuickSettingsOrderEvidence>('state'),
        async restore() { if (restored) return; expect(await call('restore')).toEqual({ sendRestored: true, connectRestored: true, pending: 0, absent: true }); restored = true },
        async dispose() { if (!page.isClosed()) { if (!restored) await this.restore(); await page.close() }; try { await inspector.detach() } catch { /* closed test document */ } },
    }
}
