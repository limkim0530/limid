import { describe, expect, it } from 'vitest'
import * as root from './index'
import {
    PROVIDER_MODELS_PORT_V1, providerModelsClientMessageV1Schema, providerModelsDraftSchema, providerModelsResultSchema,
    providerModelsWorkerMessageV1Schema,
} from './provider-models'
import { PROTOCOL_DIALECTS, PROVIDER_DIALECTS, PROVIDER_PROTOCOLS } from './settings'

const connection = { protocol: 'openai-chat', dialect: 'standard', baseUrl: 'https://example.com/v1', apiKey: 'synthetic-key' }
const completed = { version: 1, type: 'provider-models.completed', requestId: 'request-1', payload: { modelIds: ['model-a'], truncated: false } }

describe('temporary Options-only model list contract', () => {
    for (const protocol of PROVIDER_PROTOCOLS) for (const dialect of PROVIDER_DIALECTS) {
        it(`${protocol} / ${dialect} follows the existing dialect table`, () => {
            expect(providerModelsDraftSchema.safeParse({ ...connection, protocol, dialect }).success).toBe(PROTOCOL_DIALECTS[protocol].includes(dialect))
        })
    }
    it.each(['protocol', 'dialect', 'baseUrl', 'apiKey'])('requires %s even for an unsaved draft', field => {
        const raw: Record<string, unknown> = { ...connection }; Reflect.deleteProperty(raw, field)
        expect(providerModelsDraftSchema.safeParse(raw).success).toBe(false)
        expect(providerModelsDraftSchema.safeParse({ ...connection, [field]: null }).success).toBe(false)
        expect(providerModelsDraftSchema.safeParse({ ...connection, [field]: 1 }).success).toBe(false)
    })
    it.each(['', ' ', '\t'])('standard rejects blank keys %j; custom and Azure retain their empty-key behavior', apiKey => {
        expect(providerModelsDraftSchema.safeParse({ ...connection, apiKey }).success).toBe(false)
        for (const dialect of ['custom', 'azure']) expect(providerModelsDraftSchema.safeParse({ ...connection, dialect, apiKey }).success).toBe(true)
    })
    it.each(['a\rb', 'a\nb', 'a\r\nb'])('rejects header injection %j in every dialect', apiKey => {
        expect(providerModelsDraftSchema.safeParse({ ...connection, apiKey }).success).toBe(false)
        expect(providerModelsDraftSchema.safeParse({ ...connection, dialect: 'custom', apiKey }).success).toBe(false)
    })
    it('bounds UTF-16 fields and preserves the supplied key without trimming', () => {
        expect(providerModelsDraftSchema.parse({ ...connection, baseUrl: 'x'.repeat(2048), apiKey: 'x'.repeat(4096) }).apiKey.length).toBe(4096)
        expect(providerModelsDraftSchema.safeParse({ ...connection, baseUrl: 'x'.repeat(2049) }).success).toBe(false)
        expect(providerModelsDraftSchema.safeParse({ ...connection, apiKey: 'x'.repeat(4097) }).success).toBe(false)
        expect(providerModelsDraftSchema.parse({ ...connection, apiKey: '  synthetic-key  ' }).apiKey).toBe('  synthetic-key  ')
    })
    it('strips stored-provider and arbitrary endpoint fields from the temporary payload', () => {
        expect(providerModelsDraftSchema.parse({ ...connection, models: [], name: 'draft', nextUrl: 'https://elsewhere.invalid' })).toEqual(connection)
        expect(providerModelsClientMessageV1Schema.parse({ version: 1, type: 'provider-models.start', requestId: 'a-1', payload: { connection, settings: {} }, ignored: true })).toEqual({ version: 1, type: 'provider-models.start', requestId: 'a-1', payload: { connection } })
    })
    it('allows an empty result and an explicit false; never defaults the truncation flag', () => {
        expect(providerModelsResultSchema.parse({ modelIds: [], truncated: false })).toEqual({ modelIds: [], truncated: false })
        for (const truncated of [undefined, null, 0, 'false']) expect(providerModelsResultSchema.safeParse({ modelIds: [], truncated }).success).toBe(false)
    })
    it.each(['', ' model', 'model ', 'x'.repeat(201), 'a\u0000b', 'a\u007fb', 'a\u0085b', '\ud800', '\udc00', 'a\n'])('refuses malformed model ID %j', id => {
        expect(providerModelsResultSchema.safeParse({ modelIds: [id], truncated: false }).success).toBe(false)
    })
    it('keeps case, Unicode, slash spelling and first order, with exactly 1000 unique IDs', () => {
        const modelIds = ['A', 'a', '模型😀', 'models/nested', 'x'.repeat(200), ...Array.from({ length: 995 }, (_, index) => `id-${index}`)]
        expect(providerModelsResultSchema.parse({ modelIds, truncated: true, capabilities: {} })).toEqual({ modelIds, truncated: true })
        expect(providerModelsResultSchema.safeParse({ modelIds: [...modelIds, 'more'], truncated: false }).success).toBe(false)
        expect(providerModelsResultSchema.safeParse({ modelIds: ['a', 'a'], truncated: false }).success).toBe(false)
    })
    it.each(['', 'a'.repeat(65), 'a b', 'a\n', '../x', 'a_b'])('rejects unsafe correlation ID %j', requestId => {
        expect(providerModelsWorkerMessageV1Schema.safeParse({ ...completed, requestId }).success).toBe(false)
    })
    it.each([{ version: 2 }, { version: '1' }, { type: 'translation.completed' }, { payload: null }, { payload: { modelIds: ['a'] } }])('rejects malformed current terminal %j', patch => {
        expect(providerModelsWorkerMessageV1Schema.safeParse({ ...completed, ...patch }).success).toBe(false)
    })
    it('validates the entire public error and removes unknown causes and fields', () => {
        const raw = { version: 1, type: 'provider-models.failed', requestId: 'a', payload: { error: { code: 'NETWORK_FAILED', message: 'Safe', retryable: true, reason: 'models-network-failed', cause: 'private' } } }
        expect(providerModelsWorkerMessageV1Schema.parse(raw)).toEqual({ ...raw, payload: { error: { code: 'NETWORK_FAILED', message: 'Safe', retryable: true, reason: 'models-network-failed' } } })
        for (const patch of [{ code: 'INTERNAL' }, { reason: 'private/key' }, { retryable: 'yes' }, { status: 600 }, { message: 'x'.repeat(501) }]) {
            expect(providerModelsWorkerMessageV1Schema.safeParse({ ...raw, payload: { error: { ...raw.payload.error, ...patch } } }).success).toBe(false)
        }
    })
    it('keeps the Port and runtime schemas out of the root runtime exports', () => {
        expect(PROVIDER_MODELS_PORT_V1).toBe('provider-models.v1')
        expect(root).not.toHaveProperty('providerModelsDraftSchema')
        expect(root).not.toHaveProperty('providerModelsWorkerMessageV1Schema')
        expect(root).not.toHaveProperty('PROVIDER_MODELS_PORT_V1')
    })
})
