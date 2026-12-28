import { expect, type Page } from '@playwright/test'

export type SettingsReplyType = 'management.settings.get' | 'management.settings.save' | 'management.settings.reset'
    | 'workbench.settings.get' | 'workbench.session.get' | 'options.open'
export type SettingsReplyOutcome = 'success' | 'transport-failure'
export interface SettingsReplySnapshot {
    counts: Record<string, number>
    waiting: number[]
    nativeCompleted: number[]
    settled: number[]
    consumedIds: string[]
}
interface SettingsReplyControl {
    hold(type: SettingsReplyType, outcome: SettingsReplyOutcome): number
    snapshot(): SettingsReplySnapshot
    release(id: number): void
    cleanup(): boolean
}
type TestGlobal = typeof globalThis & { __limidE2E_SettingsReplies: SettingsReplyControl }

/** Holds the real native Worker reply after its handler completes; never supplies a replacement success payload. */
export async function installSettingsReplies(page: Page, initial: { type: SettingsReplyType; outcome: SettingsReplyOutcome }[] = []): Promise<void> {
    await page.addInitScript((initial) => {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return
        const sendDescriptor = Object.getOwnPropertyDescriptor(chrome.runtime, 'sendMessage')
        const windowDescriptor = Object.getOwnPropertyDescriptor(chrome.windows, 'getCurrent')
        const permissionDescriptor = Object.getOwnPropertyDescriptor(chrome.permissions, 'request')
        const send = chrome.runtime.sendMessage.bind(chrome.runtime)
        const identify = chrome.windows.getCurrent.bind(chrome.windows)
        const permission = chrome.permissions.request.bind(chrome.permissions)
        let sequence = 0
        const counts: Record<string, number> = {}
        const armed: { id: number; type: SettingsReplyType; outcome: SettingsReplyOutcome }[] = []
        const held = new Map<number, { outcome: SettingsReplyOutcome; value: unknown; resolve: (value: unknown) => void; reject: (reason: Error) => void }>()
        const nativeCompleted: number[] = [], settled: number[] = []
        const consumedIds: string[] = []
        const count = (type: string): void => { counts[type] = (counts[type] ?? 0) + 1 }
        const hold = (type: SettingsReplyType, outcome: SettingsReplyOutcome): number => {
            if (armed.length + held.size >= 4) throw new Error('Too many controlled Settings replies')
            const id = ++sequence
            armed.push({ id, type, outcome })
            return id
        }
        const release = (id: number): void => {
            const reply = held.get(id)
            if (!reply) throw new Error('The real Worker reply is not held')
            held.delete(id)
            if (reply.outcome === 'transport-failure') reply.reject(new Error('Synthetic transport failure after the native Worker response'))
            else reply.resolve(reply.value)
        }
        const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
            if (area === 'local' && 'settings' in changes) count('settings-notification')
        }
        chrome.storage.onChanged.addListener(changed)
        const control: SettingsReplyControl = {
            hold,
            release,
            snapshot: () => ({ counts: { ...counts }, waiting: [...held.keys()], nativeCompleted: [...nativeCompleted], settled: [...settled], consumedIds: [...consumedIds] }),
            cleanup: () => {
                for (const id of held.keys()) release(id)
                armed.length = 0
                chrome.storage.onChanged.removeListener(changed)
                Object.defineProperty(chrome.runtime, 'sendMessage', sendDescriptor ?? { configurable: true, writable: true, value: send })
                Object.defineProperty(chrome.windows, 'getCurrent', windowDescriptor ?? { configurable: true, writable: true, value: identify })
                Object.defineProperty(chrome.permissions, 'request', permissionDescriptor ?? { configurable: true, writable: true, value: permission })
                delete (globalThis as Partial<TestGlobal>).__limidE2E_SettingsReplies
                return !('__limidE2E_SettingsReplies' in globalThis)
                    && (!sendDescriptor || Object.getOwnPropertyDescriptor(chrome.runtime, 'sendMessage')?.value === sendDescriptor.value)
            },
        }
        Object.assign(globalThis, { __limidE2E_SettingsReplies: control })
        for (const gate of initial) hold(gate.type, gate.outcome)
        Object.defineProperty(chrome.windows, 'getCurrent', { configurable: true, writable: true, value: async () => { count('windows.getCurrent'); return await identify() } })
        Object.defineProperty(chrome.permissions, 'request', { configurable: true, writable: true, value: async (request: chrome.permissions.Permissions) => { count('permissions.request'); return await permission(request) } })
        Object.defineProperty(chrome.runtime, 'sendMessage', { configurable: true, writable: true, value: async (message: unknown): Promise<unknown> => {
            const type = typeof message === 'object' && message !== null && 'type' in message && typeof message.type === 'string' ? message.type : 'unknown'
            count(type)
            if (type === 'workbench.handoff.consume' && typeof message === 'object' && message !== null && 'id' in message && typeof message.id === 'string') consumedIds.push(message.id)
            const index = armed.findIndex((gate) => gate.type === type)
            const gate = index < 0 ? undefined : armed.splice(index, 1)[0]
            const value: unknown = await send(message)
            if (!gate) return value
            nativeCompleted.push(gate.id)
            try {
                return await new Promise<unknown>((resolve, reject) => { held.set(gate.id, { outcome: gate.outcome, value, resolve, reject }) })
            } finally { settled.push(gate.id) }
        } })
    }, initial)
}

export async function holdSettingsReply(page: Page, type: SettingsReplyType, outcome: SettingsReplyOutcome = 'success'): Promise<number> {
    return page.evaluate(({ type, outcome }) => (globalThis as TestGlobal).__limidE2E_SettingsReplies.hold(type, outcome), { type, outcome })
}
export async function settingsReplySnapshot(page: Page): Promise<SettingsReplySnapshot> {
    return page.evaluate(() => (globalThis as TestGlobal).__limidE2E_SettingsReplies.snapshot())
}
export async function waitSettingsReply(page: Page, id: number): Promise<void> {
    await expect.poll(async () => (await settingsReplySnapshot(page)).waiting.includes(id)).toBe(true)
    expect((await settingsReplySnapshot(page)).nativeCompleted).toContain(id)
}
export async function releaseSettingsReply(page: Page, id: number): Promise<void> {
    await page.evaluate((id) => { (globalThis as TestGlobal).__limidE2E_SettingsReplies.release(id) }, id)
    await expect.poll(async () => (await settingsReplySnapshot(page)).settled.includes(id)).toBe(true)
    // The client has observed the terminal reply; allow both its promise reactions and React's DOM commit.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}
export async function cleanupSettingsReplies(page: Page): Promise<boolean> {
    return page.evaluate(() => (globalThis as TestGlobal).__limidE2E_SettingsReplies.cleanup())
}
