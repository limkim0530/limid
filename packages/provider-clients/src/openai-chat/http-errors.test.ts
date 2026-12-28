import { describe, expect, it, vi } from 'vitest'
import { looksLikeHtml, mapHttpError, parseRetryAfter, readProviderErrorHint } from './http-errors'
import { normalizeBaseUrl } from './normalize-base-url'
import * as fx from './fixtures/sse-fixtures'
import { AZURE_DIALECT, CUSTOM_DIALECT, STANDARD_DIALECT } from './dialects'

describe('normalizeBaseUrl', () => {
    it('strips trailing slashes and derives the origin pattern', () => {
        const result = normalizeBaseUrl('https://api.openai.com/v1/')
        expect(result.url.toString()).toBe('https://api.openai.com/v1')
        expect(result.originPattern).toBe('https://api.openai.com/*')
    })

    it('keeps non-default ports in the origin pattern', () => {
        expect(normalizeBaseUrl('http://localhost:11434/v1').originPattern).toBe('http://localhost:11434/*')
    })

    it('rejects non-http protocols, credentials, query and fragment', () => {
        for (const bad of ['ftp://x.example/v1', 'chrome-extension://abc/v1', 'https://user:pw@x.example/v1', 'https://x.example/v1?x=1', 'https://x.example/v1#frag', 'not a url']) {
            expect(() => normalizeBaseUrl(bad), bad).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        }
    })

    it('rejects plain http except loopback and local-network hosts', () => {
        expect(() => normalizeBaseUrl('http://internal.example/v1')).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }))
        expect(normalizeBaseUrl('http://127.0.0.1:8080/v1').originPattern).toBe('http://127.0.0.1:8080/*')
        expect(normalizeBaseUrl('http://192.168.1.20:11434/v1').originPattern).toBe('http://192.168.1.20:11434/*')
        expect(normalizeBaseUrl('http://nas.local:11434/v1').originPattern).toBe('http://nas.local:11434/*')
        for (const bad of ['http://example.com/v1', 'http://[::1]:11434/v1', 'http://8.8.8.8/v1']) {
            expect(() => normalizeBaseUrl(bad), bad).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID', reason: 'base-url-insecure' }))
        }
    })
})

describe('dialects', () => {
    const base = normalizeBaseUrl('https://api.openai.com/v1').url

    it('standard: bearer auth and /chat/completions', () => {
        expect(STANDARD_DIALECT.endpoint(base, 'gpt-4o').toString()).toBe('https://api.openai.com/v1/chat/completions')
        expect(STANDARD_DIALECT.headers('sk-1')).toEqual({ Authorization: 'Bearer sk-1' })
    })

    it('azure: api-key header', () => {
        const azureBase = normalizeBaseUrl('https://my-res.openai.azure.com/openai/v1').url
        expect(AZURE_DIALECT.endpoint(azureBase, 'my-deployment').toString()).toBe('https://my-res.openai.azure.com/openai/v1/chat/completions')
        expect(AZURE_DIALECT.headers('k')).toEqual({ 'api-key': 'k' })
    })

    it('custom: omits Authorization when the key is empty (local servers)', () => {
        expect(CUSTOM_DIALECT.headers('')).toEqual({})
        expect(CUSTOM_DIALECT.maxOutputTokensField).toBe('max_tokens')
    })
})

describe('mapHttpError', () => {
    it('401 -> AUTH_INVALID without leaking the provider message', () => {
        const error = mapHttpError(401, fx.unauthorizedBody, new Headers())
        expect(error.code).toBe('AUTH_INVALID')
        expect(error.retryable).toBe(false)
        expect(error.status).toBe(401)
        expect(error.message).not.toContain('sk-abc')
    })

    it('429 -> RATE_LIMITED with Retry-After', () => {
        const error = mapHttpError(429, fx.rateLimitedBody, new Headers({ 'retry-after': '7' }))
        expect(error.code).toBe('RATE_LIMITED')
        expect(error.retryable).toBe(true)
        expect(error.message).toContain('7s')
    })

    it('5xx -> PROVIDER_UNAVAILABLE retryable', () => {
        expect(mapHttpError(503, '', new Headers())).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true, status: 503 })
    })

    it('400 unsupported parameter -> CONFIG_INVALID, not retried automatically', () => {
        const error = mapHttpError(400, fx.unsupportedParameterBody, new Headers())
        expect(error.code).toBe('CONFIG_INVALID')
        expect(error.retryable).toBe(false)
        expect(error.message).toContain('unsupported_parameter')
    })

    it('404 -> CONFIG_INVALID', () => {
        expect(mapHttpError(404, '{"error":{"message":"no such model"}}', new Headers())).toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-not-found' })
    })

    it('a Responses-only model requested on Chat Completions is model-requires-responses, not endpoint-not-found', () => {
        const body = JSON.stringify({ error: { message: 'This model is only supported in v1/responses and not in v1/chat/completions.', type: 'invalid_request_error', param: 'model', code: null } })
        expect(readProviderErrorHint(body)).toEqual({ type: 'invalid_request_error', shape: 'responses-only' })
        for (const status of [404, 400]) {
            const error = mapHttpError(status, body, new Headers())
            expect(error, String(status)).toMatchObject({ code: 'CONFIG_INVALID', reason: 'model-requires-responses', status, retryable: false })
            expect(error.message).toContain('OpenAI Responses')
            expect(error.message).not.toContain('v1/chat/completions')
        }
        // Only the fixed prefix counts; a look-alike message elsewhere in the body, or on another status, changes nothing.
        expect(mapHttpError(404, JSON.stringify({ error: { message: 'Model not found. This model is only supported in v1/responses' } }), new Headers())).toMatchObject({ reason: 'endpoint-not-found' })
        expect(mapHttpError(500, body, new Headers())).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
        expect(mapHttpError(404, '{"error":{"message":"no such model"}}', new Headers())).toMatchObject({ reason: 'endpoint-not-found' })
    })

    it('a Google-shaped 400 is an endpoint/protocol mismatch, never a generic rejection', () => {
        // An Anthropic request forwarded by a gateway to a Gemini endpoint.
        const googleBody = JSON.stringify({ error: { code: 400, message: 'Invalid JSON payload received. Unknown name "messages": Cannot find field.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.BadRequest' }] } })
        expect(readProviderErrorHint(googleBody)).toEqual({ shape: 'google' })
        const error = mapHttpError(400, googleBody, new Headers())
        expect(error).toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-protocol-mismatch', status: 400, retryable: false })
        expect(error.message).not.toContain('messages')
        // Google's other 400s (e.g. a bad key reported with a string status) stay generic rejections.
        expect(mapHttpError(400, JSON.stringify({ error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT' } }), new Headers())).toMatchObject({ reason: 'request-rejected' })
        expect(mapHttpError(422, googleBody, new Headers())).toMatchObject({ reason: 'endpoint-protocol-mismatch' })
    })

    it('an HTML reply on any status is "not an API" and beats the status mapping', () => {
        expect(looksLikeHtml(new Headers({ 'content-type': 'text/html; charset=utf-8' }), '')).toBe(true)
        expect(looksLikeHtml(undefined, '\n  <!DOCTYPE html><html>')).toBe(true)
        expect(looksLikeHtml(undefined, '<HTML lang="en">')).toBe(true)
        expect(looksLikeHtml(new Headers({ 'content-type': 'application/json' }), '{"error":"<html>"}')).toBe(false)
        for (const status of [200, 401, 404, 429, 502]) {
            expect(mapHttpError(status, '<html><body>Login</body></html>', new Headers()), String(status)).toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-not-api', status })
            expect(mapHttpError(status, '', new Headers({ 'content-type': 'text/html' })), String(status)).toMatchObject({ reason: 'endpoint-not-api' })
        }
        expect(mapHttpError(404, '<html>not found</html>', new Headers()).message).not.toContain('not found')
    })

    it('parseRetryAfter handles seconds and dates', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-12-13T00:00:00Z'))
        try {
            expect(parseRetryAfter('3')).toBe(3)
            expect(parseRetryAfter(null)).toBeUndefined()
            expect(parseRetryAfter('garbage')).toBeUndefined()
            expect(parseRetryAfter(new Date(Date.now() + 10_000).toUTCString())).toBe(10)
        } finally { vi.useRealTimers() }
    })
})
