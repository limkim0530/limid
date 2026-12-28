import { vi } from 'vitest'

/** Queued events can still invoke removed callbacks; request ownership must reject them. */
export class ControlledProviderModelsPort {
    readonly name = 'provider-models.v1'
    sender: { id?: string; url?: string } | undefined = { id: 'extension-id', url: 'chrome-extension://extension-id/options.html' }
    readonly messages = new Set<(raw: unknown) => void>()
    readonly disconnects = new Set<() => void>()
    readonly addedMessages: ((raw: unknown) => void)[] = []
    readonly addedDisconnects: (() => void)[] = []
    readonly onMessage = {
        addListener: vi.fn((callback: (raw: unknown) => void) => { this.messages.add(callback); this.addedMessages.push(callback) }),
        removeListener: vi.fn((callback: (raw: unknown) => void) => { this.messages.delete(callback) }),
    }
    readonly onDisconnect = {
        addListener: vi.fn((callback: () => void) => { this.disconnects.add(callback); this.addedDisconnects.push(callback) }),
        removeListener: vi.fn((callback: () => void) => { this.disconnects.delete(callback) }),
    }
    readonly postMessage = vi.fn<(raw: unknown) => void>()
    readonly disconnect = vi.fn(() => { this.emitDisconnect() })
    emit(raw: unknown): void { for (const callback of [...this.messages]) callback(raw) }
    emitDisconnect(): void { for (const callback of [...this.disconnects]) callback() }
}

export function modelsDeferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
