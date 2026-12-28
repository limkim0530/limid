import { MAX_RECOGNITION_IMAGE_LENGTH, type RecognitionStart } from '@limid/contracts/recognition'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecognitionPort } from '../../platform/chrome/runtime/recognition-port-client'
import { MODEL_IMAGE_LIMIT, MODEL_PNG_BYTES, modelEngine } from './model-engine'

const target = { providerId: 'p1', modelId: 'vision-model', providerName: 'Provider' }
const live = () => new AbortController().signal
let sent: RecognitionStart[]
let answer: (message: unknown) => void
const connect = vi.fn((): RecognitionPort => ({
    postMessage: message => { sent.push(message) }, disconnect: () => undefined,
    onMessage: { addListener: callback => { answer = callback } }, onDisconnect: { addListener: () => undefined },
}))
beforeEach(() => { sent = []; connect.mockClear() })

/** A canvas whose PNG and JPEG have these sizes. */
function canvas(png: number, jpeg = 10) {
    const convertToBlob = vi.fn(async (options?: ImageEncodeOptions) => ({ size: options?.type === 'image/png' ? png : jpeg, type: options?.type ?? '' }) as Blob)
    return Object.assign({ convertToBlob } as unknown as OffscreenCanvas, { requests: convertToBlob.mock.calls })
}

describe('recognition by a model', () => {
    it('keeps the selected pixels, and only shrinks what is over 4 million', () => {
        const { size, timeoutMs } = modelEngine(connect, target)
        expect(size({ width: 40, height: 50 })).toEqual({ width: 40, height: 50 })
        expect(size({ width: 2000, height: 2000 })).toEqual({ width: 2000, height: 2000 })
        expect(size({ width: 4000, height: 4000 })).toEqual({ width: 2000, height: 2000 })
        // The Worker owns the waiting time.
        expect(timeoutMs).toBeUndefined()
    })

    it('sends PNG up to its limit and JPEG above it', async () => {
        const { encode } = modelEngine(connect, target)
        expect((await encode(canvas(MODEL_PNG_BYTES))).type).toBe('image/png')
        const large = canvas(MODEL_PNG_BYTES + 1)
        expect((await encode(large)).type).toBe('image/jpeg')
        expect(large.requests.at(-1)).toEqual([{ type: 'image/jpeg', quality: .9 }])
        expect(Math.ceil(MODEL_PNG_BYTES / 3) * 4).toBeLessThanOrEqual(MODEL_IMAGE_LIMIT)
        expect(MODEL_IMAGE_LIMIT).toBe(MAX_RECOGNITION_IMAGE_LENGTH)
    })

    it.each(['image/png', 'image/jpeg'] as const)('sends one %s to the shown receiver', async type => {
        const reading = modelEngine(connect, target).recognize(new Blob(['pixels'], { type }), live())
        await vi.waitFor(() => { expect(sent).toHaveLength(1) })
        expect(sent).toEqual([{ version: 1, type: 'recognition.start', payload: { providerId: 'p1', modelId: 'vision-model', image: { mimeType: type, data: btoa('pixels') } } }])
        answer({ version: 1, type: 'recognition.completed', payload: { text: 'Hello' } })
        expect(await reading).toEqual({ text: 'Hello' })
    })

    it('refuses a picture that is still too large and sends nothing', async () => {
        const picture = new Blob([new Uint8Array(MODEL_IMAGE_LIMIT / 4 * 3 + 1)], { type: 'image/jpeg' })
        await expect(modelEngine(connect, target).recognize(picture, live())).rejects.toMatchObject({ error: { reason: 'image-too-large' } })
        expect(connect).not.toHaveBeenCalled()
    })

    it('opens no port once it was cancelled', async () => {
        const task = new AbortController()
        const reading = modelEngine(connect, target).recognize(new Blob(['pixels'], { type: 'image/png' }), task.signal)
        task.abort()
        await expect(reading).rejects.toThrow()
        expect(connect).not.toHaveBeenCalled()
    })
})
