import { describe, expect, it } from 'vitest'
import * as root from './index'
import { MAX_RECOGNITION_IMAGE_LENGTH, RECOGNITION_PORT_V1, recognitionStartSchema, recognitionWorkerMessageSchema } from './recognition'

const start = { version: 1, type: 'recognition.start', payload: { providerId: 'p', modelId: 'm', image: { mimeType: 'image/png', data: 'AAAA' } } }
const withImage = (image: unknown) => ({ ...start, payload: { ...start.payload, image } })

describe('recognition port contract', () => {
    it('stays on its own subpath, away from the page bundles', () => {
        expect(RECOGNITION_PORT_V1).toBe('recognition.v1')
        expect(root).not.toHaveProperty('recognitionStartSchema')
        expect(root).not.toHaveProperty('RECOGNITION_PORT_V1')
    })

    it('takes one bounded PNG or JPEG and the receiver the page has shown', () => {
        expect(recognitionStartSchema.parse(start)).toEqual(start)
        expect(recognitionStartSchema.safeParse(withImage({ mimeType: 'image/jpeg', data: 'AAA=' })).success).toBe(true)
        // An address or a key in the message is dropped, never used.
        expect(recognitionStartSchema.parse({ ...start, payload: { ...start.payload, baseUrl: 'https://elsewhere.invalid', apiKey: 'x' } })).toEqual(start)
        for (const bad of [
            withImage({ mimeType: 'image/svg+xml', data: 'AAAA' }), withImage({ mimeType: 'image/png', data: '' }),
            withImage({ mimeType: 'image/png', data: 'data:image/png;base64,AAAA' }), withImage({ mimeType: 'image/png', data: 'AA AA' }), withImage(undefined),
            { ...start, payload: { ...start.payload, providerId: '' } }, { ...start, payload: { ...start.payload, modelId: undefined } }, { ...start, version: 2 }, null,
        ]) expect(recognitionStartSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    })

    it('stops at the size every endpoint accepts', () => {
        expect(recognitionStartSchema.safeParse(withImage({ mimeType: 'image/png', data: 'A'.repeat(MAX_RECOGNITION_IMAGE_LENGTH) })).success).toBe(true)
        expect(recognitionStartSchema.safeParse(withImage({ mimeType: 'image/png', data: 'A'.repeat(MAX_RECOGNITION_IMAGE_LENGTH + 4) })).success).toBe(false)
    })

    it('answers with text or one error', () => {
        const completed = { version: 1, type: 'recognition.completed', payload: { text: '' } }
        expect(recognitionWorkerMessageSchema.safeParse(completed).success).toBe(true)
        expect(recognitionWorkerMessageSchema.safeParse({ ...completed, payload: { text: 'a', truncated: true } }).success).toBe(true)
        expect(recognitionWorkerMessageSchema.safeParse({ ...completed, payload: {} }).success).toBe(false)
        expect(recognitionWorkerMessageSchema.safeParse({ version: 1, type: 'recognition.failed', payload: { error: { code: 'UNKNOWN', message: 'x', retryable: false } } }).success).toBe(true)
        expect(recognitionWorkerMessageSchema.safeParse({ version: 1, type: 'recognition.failed', payload: {} }).success).toBe(false)
    })
})
