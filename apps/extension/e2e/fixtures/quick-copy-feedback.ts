import type { Page } from '@playwright/test'
import { expect } from './extension'

type CopyMode = 'hold' | 'reject' | 'throw' | 'passthrough'
export interface QuickCopyEvidence {
    extensionId: string
    sendCounts: Record<string, number>
    nativeCalls: number
    pending: number[]
    copies: { id: number; text: string; mode: CopyMode; native: 'pending' | 'success' | 'failure' | 'not-called'; delivered: boolean }[]
}

/** Only holds delivery of actual native terminals. Controlled failures happen before any native write. */
function installCopyControl(extensionId: string): void {
    if (chrome.runtime.id !== extensionId) throw new Error('Incorrect extension isolated world')
    const clipboard = navigator.clipboard
    const originalWrite: (this: Clipboard, data: string) => Promise<void> = Reflect.get(clipboard, 'writeText')
    const originalDescriptor = Object.getOwnPropertyDescriptor(clipboard, 'writeText')
    const originalSend = chrome.runtime.sendMessage
    const sendCounts: Record<string, number> = {}
    const copies: QuickCopyEvidence['copies'] = []
    interface Terminal { ok: boolean; error?: unknown }
    interface Pending {
        terminal?: Terminal
        observed: Promise<unknown>
        resolve: () => void
        reject: (error: unknown) => void
        entry: QuickCopyEvidence['copies'][number]
    }
    const pending = new Map<number, Pending>()
    let armed: Exclude<CopyMode, 'passthrough'>[] = []
    let next = 0
    let nativeCalls = 0
    let restored = false
    const scope = globalThis as typeof globalThis & { __limidE2E_QuickCopyFeedback?: ReturnType<typeof controlValue> }
    chrome.runtime.sendMessage = ((...args: unknown[]): unknown => {
        const raw = args[0]
        if (!restored && typeof raw === 'object' && raw !== null && 'type' in raw && typeof raw.type === 'string') sendCounts[raw.type] = (sendCounts[raw.type] ?? 0) + 1
        return Reflect.apply(originalSend, chrome.runtime, args) as unknown
    }) as typeof chrome.runtime.sendMessage

    const deliver = (id: number): void => {
        const held = pending.get(id)
        if (!held?.terminal) throw new Error('Copy terminal is not ready')
        pending.delete(id)
        held.entry.delivered = true
        if (held.terminal.ok) held.resolve()
        else held.reject(held.terminal.error)
    }
    const write = (text: string): Promise<void> => {
        const mode = armed.shift() ?? 'passthrough'
        const id = ++next
        const entry: QuickCopyEvidence['copies'][number] = { id, text, mode, native: 'not-called', delivered: false }
        copies.push(entry)
        if (copies.length > 16) copies.shift()
        if (mode === 'throw') {
            entry.delivered = true
            throw new Error('Controlled failure before native Clipboard API')
        }
        let held: Pending | undefined
        let returned: Promise<void> | undefined
        if (mode !== 'passthrough') {
            if (pending.size >= 4) throw new Error('Copy hold limit')
            returned = new Promise<void>((resolve, reject) => {
                held = { resolve, reject, entry, observed: Promise.resolve() }
                pending.set(id, held)
            })
        }
        if (mode === 'reject') {
            held!.terminal = { ok: false, error: new Error('Controlled rejection before native Clipboard API') }
            return returned!
        }
        nativeCalls += 1
        entry.native = 'pending'
        let actual: Promise<void>
        try { actual = Reflect.apply(originalWrite, clipboard, [text]) }
        catch (error) {
            entry.native = 'failure'
            if (held) { held.terminal = { ok: false, error }; return returned! }
            entry.delivered = true
            throw error
        }
        const observed = Promise.resolve(actual).then(() => {
            entry.native = 'success'
            if (held) held.terminal = { ok: true }
            else entry.delivered = true
        }, (error: unknown) => {
            entry.native = 'failure'
            if (held) held.terminal = { ok: false, error }
            else { entry.delivered = true; throw error }
        })
        if (held) held.observed = observed
        return returned ?? observed
    }
    Object.defineProperty(clipboard, 'writeText', { configurable: true, writable: true, value: write })

    function controlValue() {
        return {
            arm(mode: Exclude<CopyMode, 'passthrough'>, count = 1) {
                if (!['hold', 'reject', 'throw'].includes(mode) || count < 1 || count > 4 || armed.length + pending.size + count > 4) throw new Error('Copy arm limit')
                armed.push(...Array.from({ length: count }, () => mode))
            },
            release(id: number) { deliver(id) },
            state(): QuickCopyEvidence { return { extensionId, sendCounts: { ...sendCounts }, nativeCalls, pending: [...pending.keys()], copies: structuredClone(copies) } },
            async restore() {
                restored = true; armed = []
                await Promise.all([...pending.values()].map((item) => item.observed))
                for (const id of [...pending.keys()]) deliver(id)
                if (originalDescriptor) Object.defineProperty(clipboard, 'writeText', originalDescriptor)
                else Reflect.deleteProperty(clipboard, 'writeText')
                chrome.runtime.sendMessage = originalSend
                delete scope.__limidE2E_QuickCopyFeedback
                const descriptor = Object.getOwnPropertyDescriptor(clipboard, 'writeText')
                const descriptorRestored = originalDescriptor
                    ? !!descriptor && descriptor.value === originalDescriptor.value && descriptor.get === originalDescriptor.get && descriptor.set === originalDescriptor.set
                        && descriptor.writable === originalDescriptor.writable && descriptor.configurable === originalDescriptor.configurable && descriptor.enumerable === originalDescriptor.enumerable
                    : descriptor === undefined
                return {
                    writeRestored: clipboard.writeText === originalWrite, receiverRestored: navigator.clipboard === clipboard,
                    descriptorRestored, sendRestored: chrome.runtime.sendMessage === originalSend, pending: pending.size,
                    absent: !('__limidE2E_QuickCopyFeedback' in scope),
                }
            },
        }
    }
    scope.__limidE2E_QuickCopyFeedback = controlValue()
}

export async function quickCopyFeedback(page: Page, extensionId: string) {
    const inspector = await page.context().newCDPSession(page)
    const worlds: { id: number }[] = []
    inspector.on('Runtime.executionContextCreated', (event: { context: { id: number } }) => { worlds.push(event.context) })
    await inspector.send('Runtime.enable')
    let contextId: number | undefined
    await expect.poll(async () => {
        for (const world of worlds) {
            const response = await inspector.send('Runtime.evaluate', { expression: 'globalThis.chrome?.runtime?.id', contextId: world.id, returnByValue: true }) as { result: { value?: unknown } }
            if (response.result.value === extensionId) { contextId = world.id; return true }
        }
        return false
    }).toBe(true)
    if (contextId === undefined) throw new Error('Extension isolated world missing')
    const worldId = contextId
    const evaluate = async <T>(expression: string): Promise<T> => {
        const reply = await inspector.send('Runtime.evaluate', { expression, contextId: worldId, awaitPromise: true, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: { text?: string } }
        if (reply.exceptionDetails) throw new Error('Isolated Copy control failed: ' + (reply.exceptionDetails.text ?? 'exception'))
        return reply.result.value as T
    }
    await evaluate<undefined>('(' + installCopyControl.toString() + ')(' + JSON.stringify(extensionId) + ')')
    const call = <T>(method: string, args: unknown[] = []) => evaluate<T>('globalThis.__limidE2E_QuickCopyFeedback.' + method + '(...' + JSON.stringify(args) + ')')
    let restored = false
    return {
        worldId,
        arm: (mode: Exclude<CopyMode, 'passthrough'>, count = 1) => call<undefined>('arm', [mode, count]),
        release: (id: number) => call<undefined>('release', [id]),
        state: () => call<QuickCopyEvidence>('state'),
        async restore() {
            if (restored) return
            expect(await call('restore')).toEqual({ writeRestored: true, receiverRestored: true, descriptorRestored: true, sendRestored: true, pending: 0, absent: true })
            restored = true
        },
        async dispose() {
            if (!page.isClosed()) { if (!restored) await this.restore(); await page.close() }
            try { await inspector.detach() } catch { /* the test document has closed */ }
        },
    }
}
