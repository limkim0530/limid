import type { ServerResponse } from 'node:http'
import type { RecordedRequest } from './fixture-server'
import type { StreamHold } from './stream-hold'

export const WORD_RESULT = 'Careful readers learn careful words. العربية 𐐀𐐁 école.\n\n**Reliable** vocabulary and co**op**erate.\n\n# Curious\n\n- Useful\n\n| Term | Meaning |\n| --- | --- |\n| lucid | clear |\n\n[Linked](https://example.com) ![Image](https://example.com/image.png)\n\n`coded` and $x^2$.\n\n<div>HTML</div>'
export const wordCapacityOutput = (kind: string): string => kind === 'cases' ? 'bad limit truncated closed. ' + WORD_RESULT
    : kind === 'unknown' ? WORD_RESULT.replace('Careful', 'unknown')
    : kind === 'repeat' ? 'careful readers careful.'
    : kind === 'large' ? 'careful '.repeat(8000) : kind === 'leaf' ? 'careful '.repeat(1100) : kind === 'rects' ? 'careful\n'.repeat(900) : kind === 'long-word' ? 'q'.repeat(100) + '. ' + WORD_RESULT : WORD_RESULT
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
export function wordRequest(record: RecordedRequest): { mode: 'preview' | 'details' | 'context' | 'ordinary'; term?: string } {
    for (const content of strings(record.body)) {
        if (content.startsWith('{"word":')) return { mode: 'preview', term: (JSON.parse(content) as { word: string }).word }
        if (content.startsWith('Look up this word: ')) return { mode: 'details', term: content.slice('Look up this word: '.length) }
        if (content.startsWith('{"contextBefore":')) return { mode: 'context', term: (JSON.parse(content) as { selectedWord: string }).selectedWord }
    }
    return { mode: 'ordinary' }
}
export function wordDetailsOutput(term: string, contextual = false): string {
    return `Word: ${term}\n\n[English] · /wɜːd/\n\n${contextual ? 'Meaning in context:\nA short meaning in this sentence.\n\nSentence meaning:\nA clear example.\n\nIdioms and collocations:\nNo idiom is present.' : 'Meanings:\n[noun] A useful expression.'}\n\nExamples:\n\n1. We practiced ${term} today.\n\n    Translation: Nous avons pratiqué ce mot.\n\n2. I remembered ${term} later.\n\n    Translation: Je me suis souvenu de ce mot.\n\n3. They used ${term} clearly.\n\n    Translation: Ils ont utilisé ce mot clairement.${contextual ? '' : '\n\nEtymology:\nA synthetic test definition.'}`
}
export async function serveWordHover(res: ServerResponse, record: RecordedRequest, finish: () => void, hold?: StreamHold): Promise<void> {
    const { mode, term = '' } = wordRequest(record)
    const capacity = record.apiKey?.slice('sk-hover-'.length)
    const output = mode === 'preview' ? term === 'bad' ? '{"phonetic":null,"meanings":[{}]}' : term === 'limit' ? 'x'.repeat(4097)
        : JSON.stringify({ phonetic: term === 'unknown' ? null : '/wɜːd/', meanings: [{ partOfSpeech: 'adjective', definition: 'attentive and thoughtful' }], audio: 'https://example.com/never-download', word: 'never-replace-term' })
        : mode === 'details' || mode === 'context' ? wordDetailsOutput(term, mode === 'context') : wordCapacityOutput(capacity ?? '')
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const event = (type: string, value: unknown): void => { res.write(`event: ${type}\ndata: ${JSON.stringify(value)}\n\n`) }
    const write = (text: string): void => {
        switch (record.protocol) {
            case 'openai-chat': event('message', { choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }); break
            case 'openai-responses': event('response.output_text.delta', { type: 'response.output_text.delta', delta: text }); break
            case 'anthropic-messages': event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }); break
            case 'gemini-generate-content': event('message', { candidates: [{ content: { parts: [{ text }] } }] }); break
        }
    }
    if (record.protocol === 'anthropic-messages') {
        event('message_start', { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } })
        event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    }
    const step = mode === 'ordinary' && ['large', 'leaf', 'rects'].includes(capacity ?? '') ? 4096 : 80
    for (let offset = 0; offset < output.length; offset += step) {
        if (record.aborted) return
        write(output.slice(offset, offset + step))
        hold?.observedDelta()
        if (hold && !hold.beforeResponse) await hold.wait
        await new Promise(resolve => setTimeout(resolve, mode === 'preview' ? 5 : 10))
    }
    if (record.aborted) return
    if (mode === 'preview' && term === 'closed') { res.end(); finish(); return }
    const cut = mode === 'preview' && term === 'truncated' || mode === 'ordinary' && capacity === 'cut'
    switch (record.protocol) {
        case 'openai-chat': event('message', { choices: [{ index: 0, delta: {}, finish_reason: cut ? 'length' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } }); res.write('data: [DONE]\n\n'); break
        case 'openai-responses': event(cut ? 'response.incomplete' : 'response.completed', { type: cut ? 'response.incomplete' : 'response.completed', response: { status: cut ? 'incomplete' : 'completed', ...(cut ? { incomplete_details: { reason: 'max_output_tokens' } } : {}), usage: { input_tokens: 10, output_tokens: 20 } } }); break
        case 'anthropic-messages': event('content_block_stop', { type: 'content_block_stop', index: 0 }); event('message_delta', { type: 'message_delta', delta: { stop_reason: cut ? 'max_tokens' : 'end_turn' }, usage: { output_tokens: 20 } }); event('message_stop', { type: 'message_stop' }); break
        case 'gemini-generate-content': event('message', { candidates: [{ finishReason: cut ? 'MAX_TOKENS' : 'STOP', content: { parts: [] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } }); break
    }
    res.end(); finish()
}
