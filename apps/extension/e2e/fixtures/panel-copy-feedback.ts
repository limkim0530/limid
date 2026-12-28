import type { Page } from '@playwright/test'
import { expect } from './extension'

type CopyMode = 'hold' | 'reject' | 'throw' | 'passthrough'
export interface PanelCopyEvidence {
    extensionId: string
    origin: string
    attemptedMessages: Record<string, number>
    forwardedMessages: Record<string, number>
    saveFailuresBeforeSend: number
    nativeCalls: number
    pending: number[]
    copies: { id: number; text: string; mode: CopyMode; native: 'pending' | 'success' | 'failure' | 'not-called'; delivered: boolean }[]
}
interface Restored {
    writeRestored: boolean
    receiverRestored: boolean
    writeDescriptorRestored: boolean
    sendRestored: boolean
    sendDescriptorRestored: boolean
    pending: number
    absent: boolean
}
interface InPageControl {
    arm(mode: Exclude<CopyMode, 'passthrough'>, count?: number): void
    failNextSave(): void
    release(id: number): void
    state(): PanelCopyEvidence
    restore(): Promise<Restored>
}
type ControlScope = typeof globalThis & { __limidE2E_PanelCopyFeedback?: InPageControl }

/** Real extension document APIs; controlled failures precede any native write or send. */
function installPanelCopyControl({ extensionId, failNextSave = false }: { extensionId: string; failNextSave?: boolean }): void {
    if (location.origin !== 'chrome-extension://' + extensionId || location.pathname !== '/sidepanel.html' || chrome.runtime.id !== extensionId) {
        throw new Error('Incorrect Panel extension document')
    }
    const scope = globalThis as ControlScope
    if (scope.__limidE2E_PanelCopyFeedback) throw new Error('Panel Copy is already controlled')
    const clipboard = navigator.clipboard
    const runtime = chrome.runtime
    const originalWrite: (this: Clipboard, text: string) => Promise<void> = Reflect.get(clipboard, 'writeText')
    const writeDescriptor = Object.getOwnPropertyDescriptor(clipboard, 'writeText')
    const originalSend = runtime.sendMessage
    const sendDescriptor = Object.getOwnPropertyDescriptor(runtime, 'sendMessage')
    const attemptedMessages: Record<string, number> = {}, forwardedMessages: Record<string, number> = {}
    const copies: PanelCopyEvidence['copies'] = []
    interface Terminal { ok: boolean; error?: unknown }
    interface Pending {
        terminal?: Terminal
        observed: Promise<unknown>
        resolve: () => void
        reject: (reason: unknown) => void
        entry: PanelCopyEvidence['copies'][number]
    }
    const pending = new Map<number, Pending>()
    let armed: Exclude<CopyMode, 'passthrough'>[] = []
    let next = 0, nativeCalls = 0, saveFailuresBeforeSend = 0
    let failSave = failNextSave, restored = false
    const send = (...args: unknown[]): unknown => {
        const raw = args[0]
        const type = typeof raw === 'object' && raw !== null && 'type' in raw && typeof raw.type === 'string' ? raw.type : undefined
        if (!restored && type) attemptedMessages[type] = (attemptedMessages[type] ?? 0) + 1
        if (!restored && failSave && type === 'workbench.session.save') {
            failSave = false; saveFailuresBeforeSend += 1
            return Promise.reject(new Error('Controlled draft save rejection before native sendMessage'))
        }
        if (!restored && type) forwardedMessages[type] = (forwardedMessages[type] ?? 0) + 1
        return Reflect.apply(originalSend, runtime, args) as unknown
    }
    Object.defineProperty(runtime, 'sendMessage', { configurable: true, writable: true, value: send })
    const deliver = (id: number): void => {
        const held = pending.get(id)
        if (!held?.terminal) throw new Error('Panel Copy native terminal is not ready')
        pending.delete(id); held.entry.delivered = true
        if (held.terminal.ok) held.resolve()
        else held.reject(held.terminal.error)
    }
    const write = (text: string): Promise<void> => {
        const mode = armed.shift() ?? 'passthrough'
        const id = ++next
        const entry: PanelCopyEvidence['copies'][number] = { id, text, mode, native: 'not-called', delivered: false }
        copies.push(entry)
        if (copies.length > 16) copies.shift()
        if (mode === 'throw') { entry.delivered = true; throw new Error('Controlled failure before native Clipboard API') }
        let held: Pending | undefined
        let returned: Promise<void> | undefined
        if (mode !== 'passthrough') {
            if (pending.size >= 4) throw new Error('Panel Copy hold limit')
            returned = new Promise<void>((resolve, reject) => { held = { resolve, reject, entry, observed: Promise.resolve() }; pending.set(id, held) })
        }
        if (mode === 'reject') {
            held!.terminal = { ok: false, error: new Error('Controlled rejection before native Clipboard API') }
            return returned!
        }
        nativeCalls += 1; entry.native = 'pending'
        let actual: Promise<void>
        try { actual = Reflect.apply(originalWrite, clipboard, [text]) }
        catch (error) {
            entry.native = 'failure'
            if (held) { held.terminal = { ok: false, error }; return returned! }
            entry.delivered = true; throw error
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
    const descriptorMatches = (actual: PropertyDescriptor | undefined, original: PropertyDescriptor | undefined): boolean => original
        ? !!actual && actual.value === original.value && actual.get === original.get && actual.set === original.set
            && actual.writable === original.writable && actual.configurable === original.configurable && actual.enumerable === original.enumerable
        : actual === undefined
    scope.__limidE2E_PanelCopyFeedback = {
        arm(mode, count = 1) {
            if (!['hold', 'reject', 'throw'].includes(mode) || count < 1 || count > 4 || armed.length + pending.size + count > 4) throw new Error('Panel Copy arm limit')
            armed.push(...Array.from({ length: count }, () => mode))
        },
        failNextSave() { if (failSave) throw new Error('A draft save failure is already armed'); failSave = true },
        release: deliver,
        state: () => ({ extensionId, origin: location.origin, attemptedMessages: { ...attemptedMessages }, forwardedMessages: { ...forwardedMessages }, saveFailuresBeforeSend, nativeCalls, pending: [...pending.keys()], copies: structuredClone(copies) }),
        async restore() {
            restored = true; armed = []; failSave = false
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                await Promise.race([
                    Promise.all([...pending.values()].map(item => item.observed)),
                    new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Native Copy cleanup exceeded 3000 ms')), 3000) }),
                ])
                for (const id of [...pending.keys()]) deliver(id)
            } finally {
                clearTimeout(timer)
                for (const [id, held] of pending) { held.entry.delivered = true; held.reject(new Error('Test document is closing before native terminal')); pending.delete(id) }
                if (writeDescriptor) Object.defineProperty(clipboard, 'writeText', writeDescriptor)
                else Reflect.deleteProperty(clipboard, 'writeText')
                if (sendDescriptor) Object.defineProperty(runtime, 'sendMessage', sendDescriptor)
                else Reflect.deleteProperty(runtime, 'sendMessage')
                delete scope.__limidE2E_PanelCopyFeedback
            }
            return {
                writeRestored: clipboard.writeText === originalWrite, receiverRestored: navigator.clipboard === clipboard,
                writeDescriptorRestored: descriptorMatches(Object.getOwnPropertyDescriptor(clipboard, 'writeText'), writeDescriptor),
                sendRestored: runtime.sendMessage === originalSend, sendDescriptorRestored: descriptorMatches(Object.getOwnPropertyDescriptor(runtime, 'sendMessage'), sendDescriptor),
                pending: pending.size, absent: !('__limidE2E_PanelCopyFeedback' in scope),
            }
        },
    }
}

function createPanelCopyHandle(page: Page) {
    let restored = false
    return {
        arm: (mode: Exclude<CopyMode, 'passthrough'>, count = 1) => page.evaluate(({ mode, count }) => (globalThis as ControlScope).__limidE2E_PanelCopyFeedback!.arm(mode, count), { mode, count }),
        failNextSave: () => page.evaluate(() => (globalThis as ControlScope).__limidE2E_PanelCopyFeedback!.failNextSave()),
        release: (id: number) => page.evaluate(id => (globalThis as ControlScope).__limidE2E_PanelCopyFeedback!.release(id), id),
        state: () => page.evaluate(() => (globalThis as ControlScope).__limidE2E_PanelCopyFeedback!.state()),
        async restore() {
            if (restored) return
            expect(await page.evaluate(() => (globalThis as ControlScope).__limidE2E_PanelCopyFeedback!.restore())).toEqual({
                writeRestored: true, receiverRestored: true, writeDescriptorRestored: true, sendRestored: true, sendDescriptorRestored: true, pending: 0, absent: true,
            })
            restored = true
        },
        async dispose() { if (!page.isClosed()) { if (!restored) await this.restore(); await page.close() } },
    }
}

export async function panelCopyFeedback(page: Page, extensionId: string) {
    await page.evaluate(installPanelCopyControl, { extensionId })
    return createPanelCopyHandle(page)
}

/** Install and optionally arm before reload so initial post-load draft saves cannot race ahead. */
export async function reloadWithPanelCopyFeedback(page: Page, extensionId: string, options?: { failNextSave?: boolean }) {
    await page.addInitScript(installPanelCopyControl, { extensionId, failNextSave: options?.failNextSave ?? false })
    await page.reload()
    return createPanelCopyHandle(page)
}
