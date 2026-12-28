import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecognitionEngine, RecognitionLanguage } from './engine'
import { crop } from './image'
import { localEngine } from './local-engine'
import { recognize } from './recognize'

vi.mock(import('./image'), async original => ({ ...await original(), crop: vi.fn() }))
const image = {} as ImageBitmap
const region = { x: 0, y: 0, width: 30, height: 40 }
const png = new Blob([], { type: 'image/png' })
const terminate = vi.fn()
const postMessage = vi.fn<(input: { png: Blob; language: RecognitionLanguage }) => void>()
let worker: Worker
const answer = (data: unknown): void => { worker.onmessage?.(new MessageEvent('message', { data })) }
const read = (language: RecognitionLanguage, signal = new AbortController().signal) => recognize(image, region, localEngine(language), signal)
const engine = (recognizeWith: RecognitionEngine['recognize'], timeoutMs?: number): RecognitionEngine => ({
    ...(timeoutMs === undefined ? {} : { timeoutMs }), size: size => size, encode: async () => png, recognize: recognizeWith,
})
beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.mocked(crop).mockReturnValue({ convertToBlob: async () => png } as unknown as OffscreenCanvas)
    worker = { postMessage, terminate } as unknown as Worker
    vi.stubGlobal('Worker', vi.fn(function (): Worker { return worker }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('recognition on this device', () => {
    it.each([['', 'empty'], [' \n', 'empty'], [' 中文\r\nHello\r', { text: ' 中文\nHello\n' }], [null, 'failed'], [{ text: 'bad' }, 'failed']])(
        'validates %j and consumes one terminal', async (data, expected) => {
            const result = read('en')
            await vi.advanceTimersByTimeAsync(0)
            expect(postMessage).toHaveBeenCalledWith({ png, language: 'en' })
            answer(data)
            worker.onmessageerror?.(new MessageEvent('messageerror'))
            await vi.advanceTimersByTimeAsync(60_001)
            expect(await result).toEqual(expected)
            expect(terminate).toHaveBeenCalledOnce()
        })

    it('enlarges a small selection', async () => {
        void read('en')
        expect(crop).toHaveBeenCalledExactlyOnceWith(image, region, { width: 60, height: 80 })
    })

    it('handles initialization failure and retries with a fresh worker', async () => {
        const first = read('zh-Hans+en')
        await vi.advanceTimersByTimeAsync(0)
        worker.onerror?.(new ErrorEvent('error'))
        expect(await first).toBe('failed')
        const stale = worker
        worker = { postMessage: vi.fn(), terminate } as unknown as Worker
        const next = read('zh-Hans+en')
        await vi.advanceTimersByTimeAsync(59_999)
        stale.onmessage?.(new MessageEvent('message', { data: 'old' }))
        stale.onerror?.(new ErrorEvent('error'))
        expect(terminate).toHaveBeenCalledOnce()
        await vi.advanceTimersByTimeAsync(1)
        expect(await next).toBe('timeout')
        expect(terminate).toHaveBeenCalledTimes(2)
    })

    it('does not launch a worker after cancellation during PNG encoding', async () => {
        const task = new AbortController()
        let release: (value: Blob) => void = () => undefined
        vi.mocked(crop).mockReturnValue({ convertToBlob: () => new Promise<Blob>(resolve => { release = resolve }) } as unknown as OffscreenCanvas)
        const pending = read('zh-Hans+en', task.signal)
        task.abort()
        release(png)
        await vi.advanceTimersByTimeAsync(60_001)
        expect(await pending).toBe('stopped')
        expect(postMessage).not.toHaveBeenCalled()
    })

    it.each([
        ['uses the English reading when the mixed one has no Chinese', ['HELLOWORLD 1', 'HELLO WORLD 1'], { text: 'HELLO WORLD 1' }, 2],
        ['keeps the mixed reading when the English one is empty', ['HELLO', ' \n'], { text: 'HELLO' }, 2],
        ['keeps the mixed reading when the English one fails', ['HELLO', null], { text: 'HELLO' }, 2],
        ['reads once when Chinese was found', ['中文 HELLO'], { text: '中文 HELLO' }, 1],
        ['reads once when nothing was found', [' '], 'empty', 1],
    ] as const)('%s', async (_name, readings, expected, count) => {
        const queue: (string | null)[] = [...readings]
        postMessage.mockImplementation(() => { void Promise.resolve().then(() => answer(queue.shift())) })
        expect(await read('zh-Hans+en')).toEqual(expected)
        expect(postMessage.mock.calls.map(([input]) => input.language)).toEqual(['zh-Hans+en', 'en'].slice(0, count))
        expect(terminate).toHaveBeenCalledTimes(count)
        postMessage.mockReset()
    })

    it.each(['timeout', 'stop'] as const)('ends both readings together on %s', async reason => {
        const task = new AbortController()
        const result = read('zh-Hans+en', task.signal)
        await vi.advanceTimersByTimeAsync(0)
        answer('HELLO')
        await vi.advanceTimersByTimeAsync(59_999)
        expect(postMessage).toHaveBeenCalledTimes(2)
        expect(terminate).toHaveBeenCalledOnce()
        if (reason === 'stop') task.abort()
        else await vi.advanceTimersByTimeAsync(1)
        expect(await result).toBe(reason === 'stop' ? 'stopped' : 'timeout')
        expect(terminate).toHaveBeenCalledTimes(2)
    })

    it('releases a canvas when PNG encoding fails', async () => {
        const canvas = { width: 20, convertToBlob: vi.fn().mockRejectedValue(Error('Encoding failure')) }
        vi.mocked(crop).mockReturnValue(canvas as unknown as OffscreenCanvas)
        expect(await read('en')).toBe('failed')
        expect(canvas.width).toBe(0)
        expect(postMessage).not.toHaveBeenCalled()
    })
})

describe('any engine', () => {
    it('receives only the prepared selection and ends with its reading', async () => {
        const reading = vi.fn<RecognitionEngine['recognize']>().mockResolvedValue({ text: '中文\r\nModel output\r', truncated: true })
        expect(await recognize(image, region, engine(reading), new AbortController().signal)).toEqual({ text: '中文\nModel output\n', truncated: true })
        expect(reading).toHaveBeenCalledExactlyOnceWith(png, expect.any(AbortSignal))
        expect(reading.mock.calls[0]![1].aborted).toBe(true)
        expect(postMessage).not.toHaveBeenCalled()
    })

    it('keeps an explained failure and hides any other', async () => {
        const error = { code: 'AUTH_INVALID' as const, message: 'x', retryable: false }
        const signal = new AbortController().signal
        expect(await recognize(image, region, engine(async () => { throw Object.assign(Error('x'), { error }) }), signal)).toEqual({ error })
        expect(await recognize(image, region, engine(async () => { throw Error('internal') }), signal)).toBe('failed')
    })

    it('has no time limit unless it asks for one', async () => {
        const settled = vi.fn(), task = new AbortController()
        void recognize(image, region, engine(() => new Promise(() => undefined)), task.signal).then(settled)
        await vi.advanceTimersByTimeAsync(3_600_000)
        expect(settled).not.toHaveBeenCalled()
        task.abort()
        await vi.advanceTimersByTimeAsync(0)
        expect(settled).toHaveBeenCalledExactlyOnceWith('stopped')
    })

    it.each(['timeout', 'stop'] as const)('is cancelled on %s and its late success or failure is dropped', async reason => {
        for (const late of ['success', 'failure']) {
            let complete!: (value: { text: string }) => void, fail!: (error: unknown) => void
            const reading = vi.fn<RecognitionEngine['recognize']>(() => new Promise((resolve, reject) => { complete = resolve; fail = reject }))
            const task = new AbortController(), settled = vi.fn()
            const result = recognize(image, region, engine(reading, 60_000), task.signal)
            void result.then(settled)
            await vi.advanceTimersByTimeAsync(59_999)
            expect(settled).not.toHaveBeenCalled()
            expect(reading.mock.calls[0]![1].aborted).toBe(false)
            if (reason === 'stop') task.abort()
            else await vi.advanceTimersByTimeAsync(1)
            expect(await result).toBe(reason === 'stop' ? 'stopped' : 'timeout')
            expect(reading.mock.calls[0]![1].aborted).toBe(true)
            if (late === 'success') complete({ text: 'Obsolete result' })
            else fail(Error('Obsolete provider error'))
            await vi.advanceTimersByTimeAsync(60_001)
            expect(settled).toHaveBeenCalledExactlyOnceWith(reason === 'stop' ? 'stopped' : 'timeout')
        }
    })
})
