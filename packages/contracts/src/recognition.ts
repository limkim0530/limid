import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'
import { recognitionTargetSchema } from './feature-settings'

/**
 * Text recognition by a configured model. One port carries one picture; disconnecting
 * cancels it. Only the area overlay and the side panel may connect.
 */
export const RECOGNITION_PORT_V1 = 'recognition.v1' as const

/** Base64 characters of one picture: about 3.75 MB of data, below the 5 MB the strictest endpoint accepts. */
export const MAX_RECOGNITION_IMAGE_LENGTH = 5_000_000

export const recognitionStartSchema = z.object({
    version: z.literal(1),
    type: z.literal('recognition.start'),
    /** The receiver the page has shown; the worker refuses when the settings name another one. */
    payload: z.extend(recognitionTargetSchema, {
        image: z.object({
            mimeType: z.enum(['image/png', 'image/jpeg']),
            data: z.string().check(z.maxLength(MAX_RECOGNITION_IMAGE_LENGTH), z.regex(/^[A-Za-z0-9+/]+={0,2}$/)),
        }),
    }),
})

export const recognitionWorkerMessageSchema = z.discriminatedUnion('type', [
    z.object({
        version: z.literal(1), type: z.literal('recognition.completed'),
        /** Empty when the picture holds no text. */
        payload: z.object({ text: z.string(), truncated: z.optional(z.literal(true)) }),
    }),
    z.object({
        version: z.literal(1), type: z.literal('recognition.failed'),
        payload: z.object({ error: publicErrorSchema }),
    }),
])

export type RecognitionStart = z.infer<typeof recognitionStartSchema>
export type RecognitionImage = RecognitionStart['payload']['image']
export type RecognitionWorkerMessage = z.infer<typeof recognitionWorkerMessageSchema>
