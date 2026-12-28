import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'
import { HISTORY_WARNINGS, tokenUsageSchema, translationResolutionSchema } from './translation-client-message'

const requestIdSchema = z.string().check(z.minLength(1), z.maxLength(64))

export const translationWorkerMessageV1Schema = z.discriminatedUnion('type', [
    z.object({
        version: z.literal(1),
        type: z.literal('translation.resolved'),
        requestId: requestIdSchema,
        payload: translationResolutionSchema,
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('translation.started'),
        requestId: requestIdSchema,
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('translation.delta'),
        requestId: requestIdSchema,
        payload: z.object({ text: z.string() }),
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('translation.completed'),
        requestId: requestIdSchema,
        payload: z.object({
            text: z.string(),
            usage: z.optional(tokenUsageSchema),
            /** Set when the worker stored this translation in history. */
            historyId: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
            historyWarning: z.optional(z.enum(HISTORY_WARNINGS)),
            /** Set when the model stopped at its output limit. */
            truncated: z.optional(z.literal(true)),
        }).check(z.refine((payload) => payload.historyId === undefined || payload.historyWarning === undefined, 'Saved history cannot have a save warning')),
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('translation.cancelled'),
        requestId: requestIdSchema,
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('translation.failed'),
        requestId: requestIdSchema,
        payload: z.object({ error: publicErrorSchema }),
    }),
])

export type TranslationWorkerMessageV1 = z.infer<typeof translationWorkerMessageV1Schema>
