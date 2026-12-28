import { vi } from 'vitest'

/** Event fake retains callbacks even after removal, to model already queued Chrome events. */
export class ControlledSettingsPort {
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
    readonly disconnect = vi.fn(() => { this.emitDisconnect() })

    asPort(): chrome.runtime.Port { return this as unknown as chrome.runtime.Port }
    emit(raw: unknown): void { for (const callback of [...this.messages]) callback(raw) }
    emitDisconnect(): void { for (const callback of [...this.disconnects]) callback() }
}
