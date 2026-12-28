import { describe, expect, it } from 'vitest'
import { TranslationError } from './errors'
import { translateSelection } from './translate-selection'
import type { ChatEvent, ChatGateway, TranslationEvent } from './types'

function gatewayFrom(events: ChatEvent[] | (() => AsyncGenerator<ChatEvent>)): ChatGateway {
    return {
        async *stream() {
            if (typeof events === 'function') {
                yield* events()
                return
            }
            for (const event of events) {
                yield event
            }
        },
    }
}

async function collect(iterable: AsyncIterable<TranslationEvent>): Promise<TranslationEvent[]> {
    const out: TranslationEvent[] = []
    for await (const event of iterable) {
        out.push(event)
    }
    return out
}

const input = { text: 'Hello', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' }

describe('translateSelection', () => {
    it('streams deltas and completes with the accumulated text', async () => {
        const gateway = gatewayFrom([
            { type: 'delta', text: '你' },
            { type: 'delta', text: '' },
            { type: 'delta', text: '好' },
            { type: 'completed', usage: { inputTokens: 10, outputTokens: 2 } },
        ])
        const events = await collect(translateSelection(input, { gateway }, new AbortController().signal))
        expect(events).toEqual([
            { type: 'started' },
            { type: 'delta', text: '你' },
            { type: 'delta', text: '好' },
            { type: 'completed', text: '你好', usage: { inputTokens: 10, outputTokens: 2 } },
        ])
    })

    it('maps thrown TranslationError to failed', async () => {
        const gateway = gatewayFrom(async function* () {
            yield { type: 'delta', text: 'a' }
            throw new TranslationError('RATE_LIMITED', 'Too many requests.', { status: 429, retryAfter: 4, reason: 'rate-limited' })
        })
        const events = await collect(translateSelection(input, { gateway }, new AbortController().signal))
        // Sub-code and Retry-After travel with the public error so the UI can localize it.
        expect(events.at(-1)).toEqual({
            type: 'failed',
            error: { code: 'RATE_LIMITED', message: 'Too many requests.', retryable: true, status: 429, reason: 'rate-limited', retryAfter: 4 },
        })
    })

    it('hides raw messages of unknown errors', async () => {
        const gateway = gatewayFrom(async function* () {
            yield { type: 'delta', text: 'a' }
            throw new Error('Bearer sk-secret leaked in stack')
        })
        const events = await collect(translateSelection(input, { gateway }, new AbortController().signal))
        const last = events.at(-1)
        expect(last?.type).toBe('failed')
        expect(JSON.stringify(last)).not.toContain('sk-secret')
    })

    it('reports STREAM_INTERRUPTED when the gateway ends without completion', async () => {
        const gateway = gatewayFrom([{ type: 'delta', text: 'partial' }])
        const events = await collect(translateSelection(input, { gateway }, new AbortController().signal))
        expect(events.at(-1)).toMatchObject({ type: 'failed', error: { code: 'STREAM_INTERRUPTED' } })
    })

    it('yields cancelled when aborted mid-stream and stops consuming', async () => {
        const controller = new AbortController()
        let pulled = 0
        const gateway = gatewayFrom(async function* () {
            for (;;) {
                pulled += 1
                yield { type: 'delta', text: 'x' }
                if (pulled === 2) {
                    controller.abort()
                }
            }
        })
        const events = await collect(translateSelection(input, { gateway }, controller.signal))
        expect(events.map((e) => e.type)).toEqual(['started', 'delta', 'delta', 'cancelled'])
        expect(pulled).toBe(3)
    })

    it('treats an already-aborted signal as cancelled without calling the gateway', async () => {
        const controller = new AbortController()
        controller.abort()
        let called = false
        const gateway: ChatGateway = {
            // eslint-disable-next-line require-yield
            async *stream() {
                called = true
            },
        }
        const events = await collect(translateSelection(input, { gateway }, controller.signal))
        expect(events).toEqual([{ type: 'cancelled' }])
        expect(called).toBe(false)
    })

    it('surfaces a timeout abort reason as REQUEST_TIMEOUT rather than cancelled', async () => {
        const controller = new AbortController()
        const gateway = gatewayFrom(async function* () {
            yield { type: 'delta', text: 'x' }
            controller.abort(new TranslationError('REQUEST_TIMEOUT', 'The provider did not respond in time.'))
            const abort = new Error('aborted')
            abort.name = 'AbortError'
            throw abort
        })
        const events = await collect(translateSelection(input, { gateway }, controller.signal))
        expect(events.at(-1)).toMatchObject({ type: 'failed', error: { code: 'REQUEST_TIMEOUT', retryable: true } })
    })
})
