import type { ChatEvent } from '@limid/core'
import { describe, expect, it } from 'vitest'
import * as fx from './fixtures/sse-fixtures'
import { parseSseStream } from './parse-sse'
import { parseOpenAIChatStream } from './parse-stream'
import { streamFromChunks } from './test-utils/fake-fetch'

async function collect(chunks: Uint8Array[]): Promise<ChatEvent[]> {
    const out: ChatEvent[] = []
    for await (const event of parseOpenAIChatStream(streamFromChunks(chunks))) {
        out.push(event)
    }
    return out
}

function textOf(events: ChatEvent[]): string {
    return events.map((e) => (e.type === 'delta' ? e.text : '')).join('')
}

describe('parseSseStream', () => {
    it('joins multi-line data and ignores comments', async () => {
        const events = []
        for await (const event of parseSseStream(streamFromChunks([fx.chunk(': hi\n\ndata: a\ndata: b\n\nevent: x\ndata: c\n\n')]))) {
            events.push(event)
        }
        expect(events).toEqual([{ data: 'a\nb' }, { event: 'x', data: 'c' }])
    })

    it('flushes a trailing event without final blank line', async () => {
        const events = []
        for await (const event of parseSseStream(streamFromChunks([fx.chunk('data: tail')]))) {
            events.push(event)
        }
        expect(events).toEqual([{ data: 'tail' }])
    })
})

describe('parseOpenAIChatStream fixtures', () => {
    it('english deltas with usage', async () => {
        const events = await collect(fx.englishDeltas)
        expect(textOf(events)).toBe('Hello, world')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 3 } })
    })

    it('multiple events in one chunk (Chinese)', async () => {
        const events = await collect(fx.chineseMultiEventChunk)
        expect(textOf(events)).toBe('你好，世界')
        expect(events.at(-1)).toEqual({ type: 'completed' })
    })

    it('UTF-8 character split across chunks', async () => {
        const events = await collect(fx.utf8SplitAcrossChunks())
        expect(textOf(events)).toBe('世界')
    })

    it('SSE line split across chunks', async () => {
        expect(textOf(await collect(fx.lineSplitAcrossChunks))).toBe('split line')
    })

    it('comments, keep-alives and CRLF', async () => {
        const events = await collect(fx.commentsAndCrlf)
        expect(textOf(events)).toBe('crlf')
        expect(events.at(-1)?.type).toBe('completed')
    })

    it('[DONE] alone counts as normal termination', async () => {
        const events = await collect(fx.doneWithoutFinishReason)
        expect(events.at(-1)?.type).toBe('completed')
    })

    it('abrupt end is STREAM_INTERRUPTED even with partial text', async () => {
        await expect(collect(fx.abruptEnd)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' })
    })

    it('mid-stream error frame is mapped and does not leak raw message', async () => {
        try {
            await collect(fx.midStreamErrorFrame)
            throw new Error('expected rejection')
        } catch (error) {
            expect(error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true })
            expect((error as Error).message).not.toContain('sk-secret')
            expect((error as Error).message).toContain('overloaded')
        }
    })

    it('ignores reasoning_content', async () => {
        expect(textOf(await collect(fx.reasoningContentIgnored))).toBe('answer')
    })

    it('malformed JSON is STREAM_INTERRUPTED', async () => {
        await expect(collect(fx.malformedJson)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' })
    })

    it('finish_reason content_filter is CONTENT_BLOCKED and not retryable', async () => {
        await expect(collect(fx.contentFilterFinish)).rejects.toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })
    })

    it.each(['stop', 'STOP', 'end_turn', 'eos'])('finish_reason %s completes', async (reason) => {
        expect(await collect(fx.finishedWith(reason))).toEqual([{ type: 'delta', text: 'partial' }, { type: 'completed' }])
    })

    it.each(['length', 'MAX_TOKENS', 'model_context_window_exceeded'])('finish_reason %s completes as truncated', async (reason) => {
        expect(await collect(fx.finishedWith(reason))).toEqual([{ type: 'delta', text: 'partial' }, { type: 'completed', truncated: true }])
    })

    // GLM: network_error. DeepSeek: insufficient_system_resource, aborted. OpenRouter: error. No tools are ever sent.
    it.each(['network_error', 'insufficient_system_resource', 'aborted', 'error', 'tool_calls', 'something_new'])('finish_reason %s is an interruption after the partial text was delivered', async (reason) => {
        const seen: ChatEvent[] = []
        await expect((async () => {
            for await (const event of parseOpenAIChatStream(streamFromChunks(fx.finishedWith(reason)))) seen.push(event)
        })()).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-stopped', retryable: true })
        expect(seen).toEqual([{ type: 'delta', text: 'partial' }])
    })

    it('GLM finish_reason sensitive is CONTENT_BLOCKED and not retryable', async () => {
        await expect(collect(fx.finishedWith('sensitive'))).rejects.toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })
    })

    it('the last finish_reason decides when text follows an earlier one', async () => {
        expect(await collect(fx.reasonBeforeMoreText('end_turn', 'length'))).toMatchObject([{ text: 'first ' }, { text: 'second' }, { type: 'completed', truncated: true }])
        expect(await collect(fx.reasonBeforeMoreText('tool_calls', 'stop'))).toMatchObject([{ text: 'first ' }, { text: 'second' }, { type: 'completed' }])
        await expect(collect(fx.reasonBeforeMoreText('aborted', null))).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-stopped' })
    })
})
