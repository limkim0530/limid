import { describe, expect, it, vi } from 'vitest'
import { createConsentClient } from './consent-client'
import type { StorageChangeEvents } from './storage-changes'

const state = (accepted: boolean) => ({ version: 1, type: 'consent.state', payload: { accepted } })

describe('consent client', () => {
    it('asks, agrees and withdraws, and rejects any other answer', async () => {
        const send = vi.fn(async (_request: unknown): Promise<unknown> => state(true))
        const client = createConsentClient(send)
        expect(await client.load()).toBe(true)
        await client.set(true)
        send.mockResolvedValueOnce(state(false))
        expect(await client.set(false)).toBe(false)
        expect(send.mock.calls.map(([request]) => request)).toEqual([
            { version: 1, type: 'consent.get' }, { version: 1, type: 'consent.set', payload: { accepted: true } }, { version: 1, type: 'consent.set', payload: { accepted: false } },
        ])
        for (const answer of [undefined, { version: 1, type: 'error', payload: { error: { code: 'UNKNOWN', message: 'x', retryable: true } } }]) {
            send.mockResolvedValueOnce(answer)
            await expect(client.load()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        }
    })

    it('reports changes of its own key in local storage until it is stopped', () => {
        const listeners = new Set<Parameters<StorageChangeEvents['addListener']>[0]>()
        const events: StorageChangeEvents = { addListener: (listener) => { listeners.add(listener) }, removeListener: (listener) => { listeners.delete(listener) } }
        const emit = (changes: Record<string, unknown>, area = 'local'): void => { for (const listener of listeners) listener(changes, area) }
        const listener = vi.fn()
        const stop = createConsentClient(async () => state(true), events).subscribe(listener)
        emit({ settings: {} })
        emit({ consent: {} }, 'session')
        expect(listener).not.toHaveBeenCalled()
        emit({ consent: {} })
        expect(listener).toHaveBeenCalledOnce()
        stop()
        expect(listeners.size).toBe(0)
    })
})
