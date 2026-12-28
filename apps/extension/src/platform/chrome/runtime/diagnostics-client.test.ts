import { describe, expect, it, vi } from 'vitest'
import { createDiagnosticsClient } from './diagnostics-client'

const events = () => {
    const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>()
    return { listeners, addListener: (listener: (changes: Record<string, unknown>, area: string) => void) => { listeners.add(listener) }, removeListener: (listener: (changes: Record<string, unknown>, area: string) => void) => { listeners.delete(listener) } }
}

describe('createDiagnosticsClient', () => {
    it.each([[undefined, []], ['broken', []], [[{ at: 1, text: 'a' }, { at: 'x' }, null], [{ at: 1, text: 'a' }]]])('reads %j as %j', async (stored, expected) => {
        expect(await createDiagnosticsClient({ get: async (key) => ({ [key]: stored }) }, events()).load()).toEqual(expected)
    })
    it('follows its own key in the session storage only', () => {
        const source = events(), listener = vi.fn()
        const stop = createDiagnosticsClient({ get: async () => ({}) }, source).subscribe(listener)
        const emit = (changes: Record<string, unknown>, area: string): void => { for (const item of source.listeners) item(changes, area) }
        emit({ diagnostics: {} }, 'local')
        emit({ other: {} }, 'session')
        expect(listener).not.toHaveBeenCalled()
        emit({ diagnostics: {} }, 'session')
        expect(listener).toHaveBeenCalledOnce()
        stop()
        expect(source.listeners.size).toBe(0)
    })
})
