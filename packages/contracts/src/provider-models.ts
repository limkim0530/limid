import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'
import { isDialectAllowed, PROVIDER_DIALECTS, PROVIDER_PROTOCOLS } from './settings'

/** Options-only, temporary connection discovery; never part of stored settings. */
export const PROVIDER_MODELS_PORT_V1 = 'provider-models.v1' as const
export const PROVIDER_MODELS_MAX_IDS = 1000
export const PROVIDER_MODELS_MAX_PAGES = 20
/** Across all pages. One page may use it whole: OpenRouter lists everything at once, about 1 MiB in December 2026. */
export const PROVIDER_MODELS_TOTAL_BYTES = 4 * 1024 * 1024
export const PROVIDER_MODELS_MAX_ROWS = 10_000
export const PROVIDER_MODELS_CURSOR_LENGTH = 1024

/** Keep exact spelling and valid Unicode; do not repair provider IDs. */
export function isProviderModelId(value: string): boolean {
    return value.length >= 1 && value.length <= 200 && value === value.trim() && isModelListScalar(value)
}

export function isModelListScalar(value: string): boolean {
    // eslint-disable-next-line no-control-regex -- The contract explicitly excludes C0/C1 controls and lone UTF-16 surrogates.
    return !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)
}

export const providerModelsDraftSchema = z.object({
    protocol: z.enum(PROVIDER_PROTOCOLS),
    dialect: z.enum(PROVIDER_DIALECTS),
    baseUrl: z.string().check(z.minLength(1), z.maxLength(2048)),
    apiKey: z.string().check(z.maxLength(4096), z.refine(value => !/[\r\n]/.test(value))),
}).check(z.superRefine((connection, ctx) => {
    if (!isDialectAllowed(connection.protocol, connection.dialect)) {
        ctx.addIssue({ code: 'custom', path: ['dialect'], params: { reason: 'dialect-not-allowed' } })
    }
    if (connection.dialect === 'standard' && !connection.apiKey.trim()) {
        ctx.addIssue({ code: 'custom', path: ['apiKey'], params: { reason: 'api-key-missing' } })
    }
}))

export const providerModelsResultSchema = z.object({
    modelIds: z.array(z.string().check(z.refine(isProviderModelId))).check(
        z.maxLength(PROVIDER_MODELS_MAX_IDS), z.refine(ids => new Set(ids).size === ids.length),
    ),
    truncated: z.boolean(),
})

export const providerModelsRequestIdSchema = z.string().check(z.regex(/^[a-zA-Z0-9-]{1,64}$/))
export const providerModelsClientMessageV1Schema = z.discriminatedUnion('type', [
    z.object({
        version: z.literal(1), type: z.literal('provider-models.start'), requestId: providerModelsRequestIdSchema,
        payload: z.object({ connection: providerModelsDraftSchema }),
    }),
    z.object({ version: z.literal(1), type: z.literal('provider-models.cancel'), requestId: providerModelsRequestIdSchema }),
])
export const providerModelsWorkerMessageV1Schema = z.discriminatedUnion('type', [
    z.object({
        version: z.literal(1), type: z.literal('provider-models.completed'), requestId: providerModelsRequestIdSchema,
        payload: providerModelsResultSchema,
    }),
    z.object({
        version: z.literal(1), type: z.literal('provider-models.failed'), requestId: providerModelsRequestIdSchema,
        payload: z.object({ error: publicErrorSchema }),
    }),
])

export type ProviderModelsDraft = z.infer<typeof providerModelsDraftSchema>
export type ProviderModelsResult = z.infer<typeof providerModelsResultSchema>
export type ProviderModelsClientMessageV1 = z.infer<typeof providerModelsClientMessageV1Schema>
export type ProviderModelsWorkerMessageV1 = z.infer<typeof providerModelsWorkerMessageV1Schema>
