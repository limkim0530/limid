import { DEFAULT_SETTINGS, SettingsConflictError } from '@limid/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_SETTINGS } from '../../../test-utils/fakes'
import { createSettingsClient } from './settings-client'

afterEach(() => vi.unstubAllGlobals())

const { history: _history, ...missingHistory } = TEST_SETTINGS
const { autoOpen: _autoOpen, ...missingAutoOpen } = TEST_SETTINGS.selection
const badPayloads = [null, undefined, missingHistory, { ...TEST_SETTINGS, selection: missingAutoOpen }]

describe('trusted current settings client', () => {
    it('sends load, save and remove-only reset requests and returns complete white-listed settings', async () => {
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'management.settings', payload: { ...TEST_SETTINGS, privateExtra: 'discard' } })
            .mockResolvedValueOnce({ version: 1, type: 'management.settings', payload: { ...TEST_SETTINGS, revision: 1 } })
            .mockResolvedValueOnce({ version: 1, type: 'management.settings', payload: DEFAULT_SETTINGS })
        const client = createSettingsClient(send)
        const loaded = await client.load()
        expect(loaded).toEqual(TEST_SETTINGS)
        expect(loaded).not.toBe(TEST_SETTINGS)
        expect(await client.save(loaded)).toEqual({ ...TEST_SETTINGS, revision: 1 })
        expect(await client.reset()).toEqual(DEFAULT_SETTINGS)
        expect(send.mock.calls).toEqual([
            [{ version: 1, type: 'management.settings.get' }],
            [{ version: 1, type: 'management.settings.save', payload: TEST_SETTINGS }],
            [{ version: 1, type: 'management.settings.reset' }],
        ])
    })

    it.each(['load', 'save', 'reset'] as const)('rejects null, missing groups and nested fields in a successful %s response', async (operation) => {
        for (const payload of badPayloads) {
            const send = vi.fn().mockResolvedValue({ version: 1, type: 'management.settings', payload })
            const client = createSettingsClient(send)
            const pending = operation === 'save' ? client.save(TEST_SETTINGS) : client[operation]()
            await expect(pending).rejects.toMatchObject({ error: { code: 'UNKNOWN', reason: 'invalid-response' } })
            expect(send).toHaveBeenCalledTimes(1)
        }
    })

    it('propagates current conflicts, safe configuration errors and transport failures without another request', async () => {
        const transport = new Error('transport unavailable')
        const error = { code: 'CONFIG_INVALID', reason: 'settings-unreadable', message: 'Stored settings could not be read.', retryable: false }
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'management.conflict' })
            .mockResolvedValueOnce({ version: 1, type: 'error', payload: { error } })
            .mockRejectedValueOnce(transport)
        const client = createSettingsClient(send)
        await expect(client.save(TEST_SETTINGS)).rejects.toBeInstanceOf(SettingsConflictError)
        await expect(client.load()).rejects.toMatchObject({ error })
        await expect(client.reset()).rejects.toBe(transport)
        expect(send).toHaveBeenCalledTimes(3)
    })

    it.each([{ version: 2, type: 'management.settings', payload: TEST_SETTINGS }, { version: 1, type: 'management.catalog' }, { version: 1, type: 'management.settings' }])('rejects an unexpected or malformed response %j', async (response) => {
        const client = createSettingsClient(vi.fn().mockResolvedValue(response))
        await expect(client.load()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
    })

    it('refreshes only for local settings changes and unsubscribes the same callback', () => {
        let callback: ((changes: Record<string, unknown>, area: string) => void) | undefined
        const events = { addListener: vi.fn((listener: typeof callback) => { callback = listener }), removeListener: vi.fn() }
        vi.stubGlobal('chrome', { storage: { onChanged: events } })
        const refresh = vi.fn()
        const unsubscribe = createSettingsClient(vi.fn()).subscribe(refresh)
        callback!({ settings: { newValue: TEST_SETTINGS } }, 'session')
        callback!({ other: { newValue: true } }, 'local')
        callback!({ settings: { newValue: TEST_SETTINGS } }, 'local')
        callback!({ settings: { oldValue: TEST_SETTINGS } }, 'local')
        expect(refresh).toHaveBeenCalledTimes(2)
        unsubscribe()
        expect(events.removeListener).toHaveBeenCalledExactlyOnceWith(callback)
    })
})
