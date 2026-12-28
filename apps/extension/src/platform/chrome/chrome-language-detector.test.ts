import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LanguageDetection } from '@limid/core/language'
import { createChromeLanguageDetector } from './chrome-language-detector'

const result: LanguageDetection = { isReliable: false, languages: [{ language: 'ga', percentage: 100 }] }
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('native language callback', () => {
    it('waits however long the browser takes, without a timer or upgrading its unreliable flag', async () => {
        let callback!: (value: LanguageDetection) => void
        const lastError = vi.fn(() => undefined), settled = vi.fn()
        const detect = createChromeLanguageDetector((_text, done) => { callback = done }, lastError)
        const pending = detect('设备', new AbortController().signal)
        void pending.then(settled)
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(3_600_000)
        expect(settled).not.toHaveBeenCalled()
        callback(result)
        expect(await pending).toEqual({ result })
        callback({ isReliable: true, languages: [] })
        expect(settled).toHaveBeenCalledExactlyOnceWith({ result })
    })
    it('retires immediately on abort, acknowledges late native errors, and does not call an already cancelled API', async () => {
        let callback!: (value: LanguageDetection) => void
        const api = vi.fn((_text: string, done: (value: LanguageDetection) => void) => { callback = done })
        const lastError = vi.fn(() => ({ message: 'late' })), controller = new AbortController()
        const detect = createChromeLanguageDetector(api, lastError)
        const pending = detect('device', controller.signal)
        const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        controller.abort()
        await rejected
        callback(result)
        expect(lastError).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
        await expect(detect('bank', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
        expect(api).toHaveBeenCalledOnce()
    })
    it('turns native throws and lastError into one local failure', async () => {
        const signal = new AbortController().signal
        expect(await createChromeLanguageDetector(() => { throw new Error('native') })('bank', signal)).toEqual({ reason: 'detection-failed' })
        expect(await createChromeLanguageDetector((_text, done) => done(result), () => ({ message: 'native' }))('bank', signal)).toEqual({ reason: 'detection-failed' })
        expect(vi.getTimerCount()).toBe(0)
    })
})
