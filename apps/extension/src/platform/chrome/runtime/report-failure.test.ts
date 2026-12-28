import { interfaceFailureSchema, type InterfaceFailure } from '@limid/contracts/diagnostics'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { failureTrace } from '../../failure-trace'
import { createFailureReport, watchFailures } from './report-failure'

const thrown = (message = 'Cannot read “private words”'): Error => Object.assign(new TypeError(message), { stack: `TypeError: ${message}
    at render (chrome-extension://abcdef/chunks/options-Bc_1.js:1:204)
    at https://example.com/private/page.js:3:9
    at async chrome-extension://abcdef/background.js:12:34` })

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => { vi.restoreAllMocks() })

describe('failureTrace', () => {
    it('names the kind and the places in the packaged scripts, not the message or other addresses', () => {
        expect(failureTrace(thrown())).toBe('TypeError,options-Bc_1.js:1:204,background.js:12:34')
    })
    it('does not take a place from a message that looks like one', () => {
        expect(failureTrace(Object.assign(new Error(), { stack: 'Error: see private.js:1:2 (chrome-extension://abcdef/secret.js:1:2)' }))).toBe('Error')
    })
    it('says only what kind of value was thrown when it is no error', () => { expect(failureTrace('private words')).toBe('string') })
})

describe('createFailureReport', () => {
    it('sends a message the worker accepts', async () => {
        const send = vi.fn<(message: InterfaceFailure) => Promise<unknown>>(async () => undefined)
        createFailureReport('options', send)(thrown())
        await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
        expect(interfaceFailureSchema.parse(send.mock.calls[0]![0]).payload).toEqual({ page: 'options', trace: 'TypeError,options-Bc_1.js:1:204,background.js:12:34' })
    })
    it.each([() => { throw new Error('Extension context invalidated.') }, () => Promise.reject(new Error('gone'))])('never fails itself', async (send) => {
        const unhandled = vi.fn()
        process.on('unhandledRejection', unhandled)
        expect(() => createFailureReport('card', send)(thrown())).not.toThrow()
        await new Promise((resolve) => { setImmediate(resolve) })
        process.off('unhandledRejection', unhandled)
        expect(unhandled).not.toHaveBeenCalled()
    })
})

describe('watchFailures', () => {
    it('reports errors and rejections, but not a notice without an error', () => {
        const target = new EventTarget(), report = vi.fn(), error = thrown()
        watchFailures(target, report)
        target.dispatchEvent(Object.assign(new Event('error'), { error: undefined, message: 'ResizeObserver loop completed with undelivered notifications.' }))
        expect(report).not.toHaveBeenCalled()
        target.dispatchEvent(Object.assign(new Event('error'), { error }))
        target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'why' }))
        expect(report.mock.calls).toEqual([[error], ['why']])
    })
})
