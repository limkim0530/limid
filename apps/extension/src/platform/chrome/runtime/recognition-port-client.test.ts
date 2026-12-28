import { recognitionWorkerMessageSchema } from '@limid/contracts/recognition'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRecognitionMessage, requestRecognition, type RecognitionPort } from './recognition-port-client'

const payload = { providerId: 'p1', modelId: 'm1', image: { mimeType: 'image/png' as const, data: 'AAAA' } }
const completed = { version: 1, type: 'recognition.completed', payload: { text: 'Hello' } }
const error = { code: 'AUTH_INVALID' as const, message: 'x', retryable: false, status: 401 }
let answer: (message: unknown) => void, drop: () => void
const port = {
    postMessage: vi.fn<RecognitionPort['postMessage']>(), disconnect: vi.fn<RecognitionPort['disconnect']>(),
    onMessage: { addListener: (callback: (message: unknown) => void) => { answer = callback } }, onDisconnect: { addListener: (callback: () => void) => { drop = callback } },
}
beforeEach(() => { vi.clearAllMocks() })
const live = () => new AbortController().signal

describe('recognition port client', () => {
    it('accepts exactly what the message schema accepts', () => {
        const candidates = [
            completed, { ...completed, payload: { text: '' } }, { ...completed, payload: { text: 'x', truncated: true } }, { ...completed, payload: { text: 'x', truncated: false } },
            { ...completed, payload: {} }, { ...completed, payload: { text: 1 } }, { ...completed, version: 2 }, { ...completed, type: 'recognition.started' }, undefined, 'x', {},
            { version: 1, type: 'recognition.failed', payload: { error } }, { version: 1, type: 'recognition.failed', payload: { error: { ...error, code: 'NOPE' } } },
            { version: 1, type: 'recognition.failed', payload: { text: 'x' } },
        ]
        for (const candidate of candidates) {
            const parsed = recognitionWorkerMessageSchema.safeParse(candidate)
            expect(parseRecognitionMessage(candidate), JSON.stringify(candidate)).toEqual(parsed.success ? parsed.data : undefined)
        }
    })

    it('sends one picture, returns the text and closes its port', async () => {
        const reading = requestRecognition(() => port, payload, live())
        expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ version: 1, type: 'recognition.start', payload })
        answer(completed)
        expect(await reading).toEqual({ text: 'Hello' })
        expect(port.disconnect).toHaveBeenCalledOnce()
    })

    it('reports a refusal, an unreadable reply and a lost connection', async () => {
        const failed = requestRecognition(() => port, payload, live())
        answer({ version: 1, type: 'recognition.failed', payload: { error } })
        await expect(failed).rejects.toMatchObject({ error })
        const broken = requestRecognition(() => port, payload, live())
        answer({ version: 1, type: 'translation.completed' })
        await expect(broken).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        const lost = requestRecognition(() => port, payload, live())
        drop()
        await expect(lost).rejects.toMatchObject({ error: { reason: 'port-lost', retryable: true } })
        await expect(requestRecognition(() => { throw Error('Extension context invalidated.') }, payload, live())).rejects.toMatchObject({ error: { reason: 'port-lost' } })
        // Nothing is sent a second time.
        expect(port.postMessage).toHaveBeenCalledTimes(3)
    })

    it('closes the port when it is cancelled', () => {
        const task = new AbortController()
        void requestRecognition(() => port, payload, task.signal)
        expect(port.disconnect).not.toHaveBeenCalled()
        task.abort()
        expect(port.disconnect).toHaveBeenCalledOnce()
    })
})
