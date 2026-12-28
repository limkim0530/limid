import { describe, expect, it } from 'vitest'
import { kernelRequestV1Schema, kernelResponseV1Schema, MAX_TRANSLATION_TEXT_CODE_POINTS } from './index'

describe('kernel.v1 messages', () => {
    it('accepts the five requests and rejects unknown types or versions', () => {
        expect(kernelRequestV1Schema.safeParse({ version: 1, type: 'selection.get' }).success).toBe(true)
        expect(kernelRequestV1Schema.safeParse({ version: 1, type: 'quick-ui.open' }).success).toBe(true)
        for (const type of ['quick-ui.open-focused', 'site-context.refresh']) {
            expect(kernelRequestV1Schema.safeParse({ version: 1, type }).success).toBe(true)
            expect(kernelRequestV1Schema.safeParse({ version: 1, type, payload: { url: 'https://foreign.example' } }).success).toBe(false)
        }
        expect(kernelRequestV1Schema.safeParse({ version: 1, type: 'site-policy.refresh' }).success).toBe(true)
        expect(kernelRequestV1Schema.safeParse({ version: 2, type: 'selection.get' }).success).toBe(false)
        expect(kernelRequestV1Schema.safeParse({ version: 1, type: 'settings.get' }).success).toBe(false)
        expect(kernelRequestV1Schema.safeParse({ version: 1, type: 'site-policy.get' }).success).toBe(false)
        expect(kernelRequestV1Schema.safeParse('selection.get').success).toBe(false)
    })

    it('validates selection replies, including the length limit', () => {
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'selection', payload: { text: 'Line one\nLine two', truncated: false } }).success).toBe(true)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'selection', payload: { truncated: false } }).success).toBe(true)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'selection', payload: { text: '', truncated: false } }).success).toBe(false)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'selection', payload: { text: 'x' } }).success).toBe(false)
        const atLimit = '😀'.repeat(MAX_TRANSLATION_TEXT_CODE_POINTS)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'selection', payload: { text: atLimit, truncated: true } }).success).toBe(true)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'selection', payload: { text: atLimit + 'a', truncated: true } }).success).toBe(false)
    })

    it('validates quick-ui.opened replies, with an optional reason, and rejects unknown reply types', () => {
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'quick-ui.opened', payload: { opened: true } }).success).toBe(true)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'no-selection' } }).success).toBe(true)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'disabled' } }).success).toBe(true)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'quick-ui.opened', payload: { opened: false, reason: 'blocked' } }).success).toBe(false)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'quick-ui.opened', payload: { opened: 'yes' } }).success).toBe(false)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'settings', payload: {} }).success).toBe(false)
        expect(kernelResponseV1Schema.safeParse(undefined).success).toBe(false)
    })

    it('accepts the site-policy.refreshed acknowledgement, which carries nothing', () => {
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'site-policy.refreshed' }).success).toBe(true)
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'site-policy.refreshed', payload: { enabled: false } }).success).toBe(true)
        expect(JSON.stringify(kernelResponseV1Schema.parse({ version: 1, type: 'site-policy.refreshed', payload: { enabled: false } }))).not.toContain('enabled')
        expect(kernelResponseV1Schema.safeParse({ version: 1, type: 'site-policy' }).success).toBe(false)
    })
})
