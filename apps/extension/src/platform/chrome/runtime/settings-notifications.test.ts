import type { SettingsProjectionV1 } from '@limid/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ControlledSettingsPort } from '../../../test-utils/settings-port'
import { subscribeSettingsProjection, subscribeVocabularyChanges } from './settings-notifications'

const projection: SettingsProjectionV1 = { version: 1, revision: 0, actions: [], hasDefaultProvider: false, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'auto', targetLanguage: 'en' }, speech: { rate: 1, voices: [] }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }
const message = { version: 1, type: 'settings.projection', payload: projection }
const vocabulary = { version: 1, type: 'vocabulary.changed' }
let ports: ControlledSettingsPort[]
let stop: (() => void)[]
const connect = vi.fn<() => chrome.runtime.Port>()

beforeEach(() => {
    vi.useFakeTimers()
    ports = []
    stop = []
    connect.mockReset().mockImplementation(() => {
        const port = new ControlledSettingsPort()
        ports.push(port)
        return port.asPort()
    })
    vi.stubGlobal('chrome', { runtime: { connect } })
})
afterEach(() => { for (const unsubscribe of stop) unsubscribe(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('settings Port current-message ownership', () => {
    it('ignores a malformed projection and accepts the next complete message', () => {
        const listener = vi.fn()
        stop.push(subscribeSettingsProjection(listener))
        ports[0]!.emit({ ...message, payload: null })
        expect(listener).not.toHaveBeenCalled()
        ports[0]!.emit(message)
        expect(listener).toHaveBeenCalledExactlyOnceWith(projection)
    })

    it('makes retained message and disconnect callbacks inert after unsubscribe', () => {
        const listener = vi.fn()
        const unsubscribe = subscribeSettingsProjection(listener)
        stop.push(unsubscribe)
        const port = ports[0]!
        const oldMessage = port.addedMessages[0]!
        const oldDisconnect = port.addedDisconnects[0]!
        unsubscribe()
        unsubscribe()
        oldMessage(message)
        oldDisconnect()
        vi.advanceTimersByTime(10000)
        expect(listener).not.toHaveBeenCalled()
        expect(connect).toHaveBeenCalledTimes(1)
        expect(port.messages.size).toBe(0)
        expect(port.disconnects.size).toBe(0)
        expect(port.disconnect).toHaveBeenCalledTimes(1)
    })

    it('rejects retired Port callbacks after a replacement connects', () => {
        const listener = vi.fn()
        stop.push(subscribeVocabularyChanges(listener))
        const previous = ports[0]!
        const oldMessage = previous.addedMessages[0]!
        const oldDisconnect = previous.addedDisconnects[0]!
        previous.emitDisconnect()
        vi.advanceTimersByTime(1000)
        ports[1]!.emit(vocabulary)
        expect(listener).toHaveBeenCalledTimes(1)
        oldMessage(vocabulary)
        oldDisconnect()
        vi.advanceTimersByTime(1000)
        expect(listener).toHaveBeenCalledTimes(1)
        expect(connect).toHaveBeenCalledTimes(2)
    })

    it('schedules just one one-second reconnect for repeated disconnect callbacks', () => {
        stop.push(subscribeVocabularyChanges(vi.fn()))
        const oldDisconnect = ports[0]!.addedDisconnects[0]!
        oldDisconnect()
        oldDisconnect()
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(999)
        expect(connect).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(1)
        expect(connect).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('checks both envelope versions and the complete projection without breaking legal successors', () => {
        const listener = vi.fn<(settings: SettingsProjectionV1) => void>()
        stop.push(subscribeSettingsProjection(listener))
        const port = ports[0]!
        for (const raw of [null, undefined, [], 'settings', {}, { ...message, version: 2 }, { ...message, payload: { ...projection, version: 2 } }, { ...message, payload: { ...projection, speech: undefined } }, { ...message, payload: { ...projection, pageAction: null } }, { version: 1, type: 'permission.result', payload: { granted: true } }, { version: 1, type: 'ok' }, vocabulary]) port.emit(raw)
        expect(listener).not.toHaveBeenCalled()
        port.emit({ ...message, extra: 'extra-only', payload: { ...projection, apiKey: 'extra-only', translation: { ...projection.translation, baseUrl: 'extra-only' } } })
        port.emit(message)
        expect(listener).toHaveBeenCalledTimes(2)
        expect(listener.mock.calls.map(([value]) => value)).toEqual([projection, projection])
        expect(listener.mock.calls[0]![0]).not.toBe(projection)
        expect(connect).toHaveBeenCalledTimes(1)
    })

    it('gives each subscription its own Port and only cleans the subscription being stopped', () => {
        const settingsListener = vi.fn()
        const vocabularyListener = vi.fn()
        const firstStop = subscribeSettingsProjection(settingsListener)
        stop.push(firstStop, subscribeVocabularyChanges(vocabularyListener))
        expect(connect.mock.calls).toEqual([[{ name: 'settings.v1' }], [{ name: 'settings.v1' }]])
        ports[0]!.emit(message)
        ports[1]!.emit({ ...vocabulary, payload: 'ignored' })
        expect(settingsListener).toHaveBeenCalledTimes(1)
        expect(vocabularyListener).toHaveBeenCalledTimes(1)
        firstStop()
        ports[1]!.emit(vocabulary)
        expect(vocabularyListener).toHaveBeenCalledTimes(2)
        expect(ports[1]!.messages.size).toBe(1)
        expect(ports[1]!.disconnect).not.toHaveBeenCalled()
    })

    it('makes old reconnect timers inert after replacement and after unsubscribe', () => {
        const scheduled = vi.spyOn(globalThis, 'setTimeout')
        const listener = vi.fn()
        const unsubscribe = subscribeVocabularyChanges(listener)
        stop.push(unsubscribe)
        ports[0]!.emitDisconnect()
        const oldTimer = scheduled.mock.calls.at(-1)![0]
        vi.advanceTimersByTime(1000)
        oldTimer()
        ports[1]!.emit(vocabulary)
        expect(connect).toHaveBeenCalledTimes(2)
        expect(listener).toHaveBeenCalledTimes(1)
        ports[1]!.emitDisconnect()
        const stoppedTimer = scheduled.mock.calls.at(-1)![0]
        unsubscribe()
        stoppedTimer()
        oldTimer()
        vi.advanceTimersByTime(10000)
        expect(connect).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
        scheduled.mockRestore()
    })

    it('retries failed connects one second at a time and can be stopped while waiting', () => {
        connect.mockImplementationOnce(() => { throw new Error('extension reloaded') }).mockImplementationOnce(() => { throw new Error('still unavailable') })
        const listener = vi.fn()
        const unsubscribe = subscribeVocabularyChanges(listener)
        stop.push(unsubscribe)
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(1000)
        expect(connect).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(1000)
        expect(connect).toHaveBeenCalledTimes(3)
        expect(ports).toHaveLength(1)
        expect(vi.getTimerCount()).toBe(0)
        ports[0]!.emit(vocabulary)
        expect(listener).toHaveBeenCalledTimes(1)
        ports[0]!.emitDisconnect()
        unsubscribe()
        vi.advanceTimersByTime(10000)
        expect(connect).toHaveBeenCalledTimes(3)
    })

    it.each(['message', 'disconnect'] as const)('retires a Port when %s callback registration partially succeeds then throws', (step) => {
        const partial = new ControlledSettingsPort()
        if (step === 'message') partial.onMessage.addListener.mockImplementationOnce((callback) => { partial.messages.add(callback); partial.addedMessages.push(callback); throw new Error('registration failed') })
        else partial.onDisconnect.addListener.mockImplementationOnce((callback) => { partial.disconnects.add(callback); partial.addedDisconnects.push(callback); throw new Error('registration failed') })
        connect.mockReturnValueOnce(partial.asPort())
        const listener = vi.fn()
        stop.push(subscribeSettingsProjection(listener))
        expect(partial.messages.size).toBe(0)
        expect(partial.disconnects.size).toBe(0)
        expect(partial.disconnect).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(1)
        partial.addedMessages[0]!(message)
        partial.addedDisconnects[0]?.()
        expect(listener).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1000)
        expect(connect).toHaveBeenCalledTimes(2)
        ports[0]!.emit(message)
        expect(listener).toHaveBeenCalledExactlyOnceWith(projection)
    })

    it('continues independent cleanup after Chrome methods throw and guards retained callbacks before parsing', () => {
        const listener = vi.fn()
        const unsubscribe = subscribeSettingsProjection(listener)
        stop.push(unsubscribe)
        const port = ports[0]!
        port.onMessage.removeListener.mockImplementation(() => { throw new Error('remove failed') })
        port.onDisconnect.removeListener.mockImplementation(() => { throw new Error('remove failed') })
        port.disconnect.mockImplementation(() => { throw new Error('disconnect failed') })
        expect(unsubscribe).not.toThrow()
        expect(port.onMessage.removeListener).toHaveBeenCalledTimes(1)
        expect(port.onDisconnect.removeListener).toHaveBeenCalledTimes(1)
        expect(port.disconnect).toHaveBeenCalledTimes(1)
        const neverParse = Object.defineProperty({}, 'version', { get() { throw new Error('stale message was parsed') } })
        expect(() => port.addedMessages[0]!(neverParse)).not.toThrow()
        port.addedDisconnects[0]!()
        vi.advanceTimersByTime(10000)
        expect(listener).not.toHaveBeenCalled()
        expect(connect).toHaveBeenCalledTimes(1)
    })

    it('does not treat a consumer exception as a connection failure or replay the message', () => {
        const consumerError = new Error('consumer failed')
        const listener = vi.fn().mockImplementationOnce(() => { throw consumerError })
        stop.push(subscribeVocabularyChanges(listener))
        expect(() => ports[0]!.emit(vocabulary)).toThrow(consumerError)
        expect(vi.getTimerCount()).toBe(0)
        expect(connect).toHaveBeenCalledTimes(1)
        ports[0]!.emit(vocabulary)
        expect(listener).toHaveBeenCalledTimes(2)
    })
})
