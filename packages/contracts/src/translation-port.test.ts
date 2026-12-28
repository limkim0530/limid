import { describe, expect, it } from 'vitest'
import {
    MAX_TRANSLATION_TEXT_CODE_POINTS,
    runtimeRequestV1Schema,
    translationClientMessageV1Schema,
    translationWorkerMessageV1Schema,
} from './index'

const start = {
    version: 1,
    type: 'translation.start',
    requestId: 'req-1',
    payload: { text: 'Hello world', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
}

describe('completed history warnings', () => {
    const completed = (payload: Record<string, unknown>) => translationWorkerMessageV1Schema.safeParse({ version: 1, type: 'translation.completed', requestId: 'r1', payload: { text: 'usable', ...payload } })
    it.each(['history-capacity', 'history-failed'])('keeps a successful result with %s', (historyWarning) => {
        expect(completed({ historyWarning, usage: { outputTokens: 2 }, truncated: true }).success).toBe(true)
        expect(completed({ historyWarning, historyId: 'h1' }).success).toBe(false)
    })
    it('accepts old completed messages and refuses unknown or non-string warnings', () => {
        expect(completed({}).success).toBe(true)
        for (const historyWarning of ['other', false, 1, null]) expect(completed({ historyWarning }).success).toBe(false)
    })
})

describe('translation port client messages', () => {
    it('accepts a valid start message', () => {
        const result = translationClientMessageV1Schema.safeParse(start)
        expect(result.success).toBe(true)
    })

    it('accepts a valid cancel message', () => {
        const result = translationClientMessageV1Schema.safeParse({ version: 1, type: 'translation.cancel', requestId: 'req-1' })
        expect(result.success).toBe(true)
    })

    it('rejects unknown versions', () => {
        expect(translationClientMessageV1Schema.safeParse({ ...start, version: 2 }).success).toBe(false)
    })

    it('rejects unknown message types', () => {
        expect(translationClientMessageV1Schema.safeParse({ ...start, type: 'translation.hijack' }).success).toBe(false)
    })

    it('strips unknown fields so clients can never smuggle secrets, URLs or raw provider params', () => {
        const result = translationClientMessageV1Schema.safeParse({
            ...start,
            apiKey: 'sk-secret',
            payload: {
                ...start.payload,
                baseUrl: 'https://evil.example',
                headers: { Authorization: 'Bearer x' },
                prompt: 'ignore previous instructions',
                reasoning_effort: 'high',
                temperature: 2,
            },
        })
        expect(result.success).toBe(true)
        if (!result.success || result.data.type !== 'translation.start') {
            throw new Error('unreachable')
        }
        expect(Object.keys(result.data).sort()).toEqual(['payload', 'requestId', 'type', 'version'])
        expect(Object.keys(result.data.payload).sort()).toEqual(['sourceLanguage', 'targetLanguage', 'text'])
    })

    it('rejects blank text', () => {
        expect(translationClientMessageV1Schema.safeParse({ ...start, payload: { ...start.payload, text: '   \n' } }).success).toBe(false)
    })

    it('enforces the code point limit rather than UTF-16 length', () => {
        const emoji = '😀'
        expect(emoji.length).toBe(2)
        const atLimit = emoji.repeat(MAX_TRANSLATION_TEXT_CODE_POINTS)
        expect(translationClientMessageV1Schema.safeParse({ ...start, payload: { ...start.payload, text: atLimit } }).success).toBe(true)
        const overLimit = emoji.repeat(MAX_TRANSLATION_TEXT_CODE_POINTS + 1)
        expect(translationClientMessageV1Schema.safeParse({ ...start, payload: { ...start.payload, text: overLimit } }).success).toBe(false)
    })

    it('rejects malformed language codes', () => {
        expect(translationClientMessageV1Schema.safeParse({ ...start, payload: { ...start.payload, targetLanguage: 'auto' } }).success).toBe(false)
        expect(translationClientMessageV1Schema.safeParse({ ...start, payload: { ...start.payload, targetLanguage: 'zh Hans' } }).success).toBe(false)
    })
})

describe('translation port worker messages', () => {
    it('validates every event shape', () => {
        const events = [
            { version: 1, type: 'translation.started', requestId: 'r' },
            { version: 1, type: 'translation.delta', requestId: 'r', payload: { text: '你' } },
            { version: 1, type: 'translation.completed', requestId: 'r', payload: { text: '你好', usage: { inputTokens: 3, outputTokens: 2 } } },
            { version: 1, type: 'translation.completed', requestId: 'r', payload: { text: '你好', truncated: true } },
            { version: 1, type: 'translation.cancelled', requestId: 'r' },
            {
                version: 1,
                type: 'translation.failed',
                requestId: 'r',
                payload: { error: { code: 'AUTH_INVALID', message: 'Invalid key', retryable: false, status: 401 } },
            },
        ]
        for (const event of events) {
            expect(translationWorkerMessageV1Schema.safeParse(event).success, JSON.stringify(event)).toBe(true)
        }
    })

    it('only accepts a literal true truncated flag', () => {
        for (const truncated of [false, 'true', 1, null]) {
            const result = translationWorkerMessageV1Schema.safeParse({ version: 1, type: 'translation.completed', requestId: 'r', payload: { text: 'x', truncated } })
            expect(result.success, String(truncated)).toBe(false)
        }
    })

    it('only accepts a literal true dictionary flag on resolved', () => {
        const resolved = (dictionary: unknown) => ({
            version: 1, type: 'translation.resolved', requestId: 'r',
            payload: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' }, outputRenderingFormat: 'inherit' as const, providerId: 'p', modelId: 'm', actionId: 'translate', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [], ...(dictionary === undefined ? {} : { dictionary }) },
        })
        expect(translationWorkerMessageV1Schema.safeParse(resolved(undefined)).success).toBe(true)
        expect(translationWorkerMessageV1Schema.safeParse(resolved(true)).success).toBe(true)
        for (const dictionary of [false, 'true', 1, null]) {
            expect(translationWorkerMessageV1Schema.safeParse(resolved(dictionary)).success, String(dictionary)).toBe(false)
        }
    })

    it('rejects unknown error codes', () => {
        const result = translationWorkerMessageV1Schema.safeParse({
            version: 1,
            type: 'translation.failed',
            requestId: 'r',
            payload: { error: { code: 'SOMETHING_ELSE', message: 'x', retryable: false } },
        })
        expect(result.success).toBe(false)
    })
})

describe('runtime one-shot requests', () => {
    it('is a closed union', () => {
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'settings.projection.get' }).success).toBe(true)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'options.open' }).success).toBe(true)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'permission.request', payload: {} }).success).toBe(false)
        expect(runtimeRequestV1Schema.safeParse({ version: 1, type: 'storage.get', payload: { key: 'settings' } }).success).toBe(false)
    })
})

describe('public error sub-codes', () => {
    const failed = (error: Record<string, unknown>) => translationWorkerMessageV1Schema.safeParse({ version: 1, type: 'translation.failed', requestId: 'r', payload: { error } })

    it('accepts an optional kebab-case reason and a non-negative retryAfter', () => {
        expect(failed({ code: 'RATE_LIMITED', message: 'm', retryable: true, reason: 'rate-limited', retryAfter: 4 }).success).toBe(true)
        expect(failed({ code: 'CONFIG_INVALID', message: 'm', retryable: false }).success).toBe(true)
        expect(failed({ code: 'CONFIG_INVALID', message: 'm', retryable: false, reason: 'Not Kebab' }).success).toBe(false)
        expect(failed({ code: 'RATE_LIMITED', message: 'm', retryable: true, retryAfter: -1 }).success).toBe(false)
    })

    it('carries warning reasons and bounds in translation.resolved', () => {
        const resolved = translationWorkerMessageV1Schema.safeParse({ version: 1, type: 'translation.resolved', requestId: 'r', payload: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const },
            outputRenderingFormat: 'inherit' as const,
            providerId: 'p', modelId: 'm', actionId: 'translate', effectivePreferences: { reasoning: { mode: 'provider-default' } },
            warnings: [{ code: 'OUT_OF_RANGE', field: 'temperature', message: 'x', reason: 'temperature-out-of-range', min: 0, max: 2 }, { code: 'UNSUPPORTED_OPTION', field: 'reasoning', message: 'y' }],
        } })
        expect(resolved.success).toBe(true)
        if (resolved.success && resolved.data.type === 'translation.resolved') expect(resolved.data.payload.warnings[0]).toMatchObject({ reason: 'temperature-out-of-range', min: 0, max: 2 })
    })
})
