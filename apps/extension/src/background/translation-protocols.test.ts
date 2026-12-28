import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import type { Settings } from '@limid/contracts'
import type { FetchLike } from '@limid/provider-clients/shared'
import { describe, expect, it, vi } from 'vitest'
import { FakePort, fakeStorageArea, memoryHistory, memorySettings, memoryVocabulary, packagedCatalogs, sseFrames, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import { handleTranslationPort } from './translation-port-handler'
import { createTranslationResultCache } from './translation-result-cache'

/**
 * The port handler never learns which protocol it drives: these tests only swap
 * the provider settings and assert the wire.
 */
const encoder = new TextEncoder()

function anthropicFrames(deltas: string[], stopReason = 'end_turn'): Uint8Array[] {
    const event = (name: string, data: Record<string, unknown>): string => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`
    const frames = [
        event('message_start', { message: { usage: { input_tokens: 5, output_tokens: 1 } } }),
        event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        ...deltas.map((text) => event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })),
        event('message_delta', { delta: { stop_reason: stopReason }, usage: { output_tokens: 2 } }),
        event('message_stop', {}),
    ]
    return frames.map((f) => encoder.encode(f))
}

function chatFrames(deltas: string[], finishReason: string): Uint8Array[] {
    return [...sseFrames(deltas, { finish: false, done: false }), encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`)]
}

function geminiFrames(deltas: string[], finishReason = 'STOP'): Uint8Array[] {
    const frame = (parts: { text: string }[], finish?: string): string =>
        `data: ${JSON.stringify({ candidates: [{ content: { parts, role: 'model' }, ...(finish ? { finishReason: finish } : {}) }], ...(finish ? { usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } } : {}) })}\n\n`
    return [...deltas.map((text) => frame([{ text }])), frame([], finishReason)].map((f) => encoder.encode(f))
}

/** OpenAI Responses stream: text deltas, then `response.completed`, or an `incomplete` / refusal ending. */
function responsesFrames(deltas: string[], ending: 'completed' | 'max_output_tokens' | 'refusal' = 'completed'): Uint8Array[] {
    const event = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: 0, ...data })}\n\n`
    const frames = [
        event('response.created', { response: { id: 'resp_e2e', status: 'in_progress' } }),
        ...deltas.map((delta) => event('response.output_text.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta })),
        ending === 'completed'
            ? event('response.completed', { response: { id: 'resp_e2e', status: 'completed', usage: { input_tokens: 5, output_tokens: 2 } } })
            : ending === 'max_output_tokens'
                ? event('response.incomplete', { response: { id: 'resp_e2e', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 5, output_tokens: 2 } } })
                : event('response.refusal.delta', { item_id: 'msg_1', output_index: 0, content_index: 1, delta: 'No.' }),
    ]
    return frames.map((f) => encoder.encode(f))
}

function recordingFetch(respond: (init: RequestInit | undefined) => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetch: FetchLike = async (input, init) => {
        calls.push({ url: input.toString(), init })
        return respond(init)
    }
    return { fetch, calls }
}

function settingsFor(protocol: Settings['providers'][number]['protocol'], modelId: string, reasoning: Settings['providers'][number]['models'][number]['generationPreferences']['reasoning']): Settings {
    const base = TEST_SETTINGS
    const baseUrl = protocol === 'anthropic-messages' ? 'https://api.anthropic.com' : protocol === 'gemini-generate-content' ? 'https://generativelanguage.googleapis.com' : 'https://api.example.com/v1'
    return {
        ...base,
        providers: [{ id: 'p1', name: 'Native', protocol, dialect: 'standard', baseUrl, apiKey: 'secret-key-value', defaultModelId: modelId, models: [{ id: modelId, generationPreferences: { reasoning } }] }],
    }
}

const start = (requestId = 'r1') => ({ version: 1, type: 'translation.start', requestId, payload: { text: 'Hello', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } })

describe('protocol wiring in the translation port', () => {
    it.each([
        { protocol: 'openai-chat', model: 'gpt-4o-mini', frames: () => sseFrames(['Learning output']) },
        { protocol: 'openai-responses', model: 'gpt-5.1', frames: () => responsesFrames(['Learning output']) },
        { protocol: 'anthropic-messages', model: 'claude-opus-5', frames: () => anthropicFrames(['Learning output']) },
        { protocol: 'gemini-generate-content', model: 'gemini-3.8-flash', frames: () => geminiFrames(['Learning output']) },
    ] as const)('compiles both fixed writing actions through $protocol without vocabulary bookkeeping', async ({ protocol, model, frames }) => {
        const settings = structuredClone(settingsFor(protocol, model, { mode: 'provider-default' }))
        settings.vocabulary = { dictionaryMode: true, autoCollect: true, highlight: false }
        settings.actions.find(item => item.id === 'big-bang')!.outputRenderingFormat = 'text'
        settings.actions.find(item => item.id === 'make-sentences')!.outputRenderingFormat = 'markdown'
        const port = new FakePort(), history = memoryHistory(), vocabulary = memoryVocabulary()
        await vocabulary.collect({ term: 'bank', description: 'saved explanation', sourceLanguage: 'en', targetLanguage: 'ja' })
        const before = structuredClone(vocabulary.items)
        const touch = vi.spyOn(vocabulary, 'touch'), collect = vi.spyOn(vocabulary, 'collect'), review = vi.spyOn(vocabulary, 'review'), changed = vi.fn()
        const { fetch, calls } = recordingFetch(() => streamResponse(frames()))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch, history, vocabulary, historySurface: 'workbench', onVocabularyChanged: changed })
        for (const actionId of ['big-bang', 'make-sentences']) {
            port.receive({ ...start(actionId), payload: { text: 'bank\r\n ice  cream', sourceLanguage: 'en', targetLanguage: 'ja', actionId } })
            expect(await port.waitForTerminal(actionId)).toMatchObject({ type: 'translation.completed', payload: { text: 'Learning output' } })
            const body: unknown = JSON.parse(calls.at(-1)!.init!.body as string)
            const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
            const fields = strings(body)
            expect(fields.filter(field => field.startsWith('{"terms":'))).toEqual(['{"terms":["bank","ice cream"]}'])
            expect(fields.filter(field => field.includes('You are a language-learning writing assistant.'))).toHaveLength(1)
            expect(fields.find(field => field.includes('writing assistant.'))).toContain('Write in Japanese')
            expect(JSON.stringify(body)).not.toContain('saved explanation')
            expect(port.posted.find(event => event.requestId === actionId && event.type === 'translation.resolved')).toMatchObject({ payload: { actionId, outputRenderingFormat: actionId === 'big-bang' ? 'text' : 'markdown' } })
            expect(port.posted.find(event => event.requestId === actionId && event.type === 'translation.resolved')).not.toHaveProperty('payload.dictionary')
        }
        expect(calls).toHaveLength(2)
        expect(history.items.map(item => item.actionId).sort()).toEqual(['big-bang', 'make-sentences'])
        expect(vocabulary.items).toEqual(before)
        for (const operation of [touch, collect, review, changed]) expect(operation).not.toHaveBeenCalled()
    })
    it.each([
        { protocol: 'openai-chat', model: 'gpt-4o-mini', frames: () => sseFrames(['Context meaning']) },
        { protocol: 'openai-responses', model: 'gpt-5.1', frames: () => responsesFrames(['Context meaning']) },
        { protocol: 'anthropic-messages', model: 'claude-opus-5', frames: () => anthropicFrames(['Context meaning']) },
        { protocol: 'gemini-generate-content', model: 'gemini-3.8-flash', frames: () => geminiFrames(['Context meaning']) },
    ] as const)('passes explicit context through $protocol and books the selected word only', async ({ protocol, model, frames }) => {
        const settings = settingsFor(protocol, model, { mode: 'provider-default' })
        settings.vocabulary = { dictionaryMode: false, autoCollect: true, highlight: false }
        const port = new FakePort(), history = memoryHistory(), vocabulary = memoryVocabulary()
        const { fetch, calls } = recordingFetch(() => streamResponse(frames()))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch, history, vocabulary, historySurface: 'workbench' })
        const text = 'The bank lends money beside the river bank.'
        const contextualLookup = { start: 4, end: 8 }
        port.receive({ ...start(), payload: { text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'translate', contextualLookup } })
        expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed', payload: { text: 'Context meaning' } })
        expect(calls).toHaveLength(1)
        const body: unknown = JSON.parse(calls[0]!.init!.body as string)
        const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
        const fields = strings(body)
        const user = fields.filter((field) => field.startsWith('{"contextBefore":'))
        expect(user).toHaveLength(1)
        expect(JSON.parse(user[0]!)).toEqual({ contextBefore: 'The ', selectedWord: 'bank', contextAfter: ' lends money beside the river bank.', selectionStart: 4, selectionEnd: 8 })
        expect(fields.filter((field) => field.includes('a learner of English'))).toHaveLength(1)
        expect(port.posted.find((message) => message.type === 'translation.resolved')).toMatchObject({ payload: { actionId: 'translate', dictionary: true } })
        expect(history.items[0]).toMatchObject({ text, contextualLookup, result: 'Context meaning' })
        expect(vocabulary.items).toHaveLength(1)
        expect(vocabulary.items[0]).toMatchObject({ term: 'bank', description: 'Context meaning', sourceLanguage: 'en', targetLanguage: 'zh-Hans', reviewCount: 0 })
        port.receive({ ...start('r2'), payload: { text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'translate', contextualLookup: { start: text.lastIndexOf('bank'), end: text.lastIndexOf('bank') + 4 } } })
        await port.waitForTerminal('r2')
        expect(history.items).toHaveLength(2)
        expect(vocabulary.items[0]?.reviewCount).toBe(1)
        expect(JSON.stringify(port.posted)).not.toContain('secret-key-value')
    })
    it('drives an Anthropic provider: /v1/messages, x-api-key, adaptive thinking, no key in the port', async () => {
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(anthropicFrames(['你', '好'])))
        const settings = settingsFor('anthropic-messages', 'claude-opus-5', { mode: 'effort', value: 'high' })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), catalogs: packagedCatalogs, fetch })
        port.receive(start())
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.completed', payload: { text: '你好', usage: { inputTokens: 5, outputTokens: 2 } } })
        expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages')
        const headers = calls[0]?.init?.headers as Record<string, string>
        expect(headers['x-api-key']).toBe('secret-key-value')
        expect(headers['anthropic-version']).toBe('2023-06-01')
        expect(headers.Authorization).toBeUndefined()
        const body = JSON.parse(calls[0]?.init?.body as string) as Record<string, unknown>
        expect(body).toMatchObject({ model: 'claude-opus-5', max_tokens: 128_000, stream: true, thinking: { type: 'adaptive' }, output_config: { effort: 'high' } })
        expect(typeof body.system).toBe('string')
        expect(JSON.stringify(port.posted)).not.toContain('secret-key-value')
        const resolved = port.posted.find((m) => m.type === 'translation.resolved')
        expect(resolved).toMatchObject({ payload: { modelId: 'claude-opus-5', effectivePreferences: { reasoning: { mode: 'effort', value: 'high' } }, warnings: [] } })
    })

    it('drives a Gemini provider: model path with alt=sse, x-goog-api-key, thinking level', async () => {
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(geminiFrames(['你', '好'])))
        const settings = settingsFor('gemini-generate-content', 'gemini-3.8-flash', { mode: 'effort', value: 'low' })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), catalogs: packagedCatalogs, fetch })
        port.receive(start())
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.completed', payload: { text: '你好', usage: { inputTokens: 5, outputTokens: 2 } } })
        expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse')
        const headers = calls[0]?.init?.headers as Record<string, string>
        expect(headers['x-goog-api-key']).toBe('secret-key-value')
        const body = JSON.parse(calls[0]?.init?.body as string) as Record<string, unknown>
        expect(body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } })
        expect(body).toHaveProperty('systemInstruction')
        expect(body).not.toHaveProperty('model')
    })

    it('a refusal ends as CONTENT_BLOCKED, is logged with its protocol and never reaches history', async () => {
        const port = new FakePort()
        const history = memoryHistory()
        const events: string[] = []
        const { fetch } = recordingFetch(() => streamResponse(anthropicFrames(['部分'], 'refusal')))
        const settings = settingsFor('anthropic-messages', 'claude-opus-5', { mode: 'provider-default' })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME,
            settings: memorySettings(settings), fetch,
            history, historySurface: 'workbench', log: (event) => events.push(`${event.event}${event.protocol ? `:${event.protocol}` : ''}`),
        })
        port.receive(start())
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONTENT_BLOCKED', retryable: false } } })
        expect(port.posted.some((m) => m.type === 'translation.delta')).toBe(true)
        expect(history.items).toHaveLength(0)
        expect(events).toContain('translation.failed:anthropic-messages')
    })

    it.each([
        ['openai-chat', 'glm-5', chatFrames(['部分'], 'network_error'), sseFrames(['完整译文'])],
        ['anthropic-messages', 'claude-opus-5', anthropicFrames(['部分'], 'pause_turn'), anthropicFrames(['完整译文'])],
    ] as const)('an answer %s stopped early is neither stored nor cached, so translating again asks the provider', async (protocol, model, stopped, complete) => {
        const history = memoryHistory()
        const settings = memorySettings(settingsFor(protocol, model, { mode: 'provider-default' }))
        const translationCache = createTranslationResultCache(fakeStorageArea())
        const { fetch, calls } = recordingFetch(() => streamResponse([...(calls.length === 1 ? stopped : complete)]))
        const run = async (requestId: string) => {
            const port = new FakePort()
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings, fetch, history, historySurface: 'workbench', translationCache })
            port.receive(start(requestId))
            return { port, terminal: await port.waitForTerminal(requestId) }
        }
        const first = await run('r1')
        expect(first.terminal).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'STREAM_INTERRUPTED', reason: 'stream-stopped', retryable: true } } })
        expect(first.port.posted.find((m) => m.type === 'translation.delta')).toMatchObject({ payload: { text: '部分' } })
        expect(history.items).toHaveLength(0)
        expect((await run('r2')).terminal).toMatchObject({ type: 'translation.completed', payload: { text: '完整译文' } })
        expect((await run('r3')).terminal).toMatchObject({ type: 'translation.completed', payload: { text: '完整译文' } })
        // The third run is served from the cache: only finished answers get there.
        expect(calls).toHaveLength(2)
    })

    it.each([
        ['openai-chat', 'glm-5', chatFrames(['截断'], 'model_context_window_exceeded')],
        ['anthropic-messages', 'claude-opus-5', anthropicFrames(['截断'], 'model_context_window_exceeded')],
    ] as const)('an answer %s cut off by a full context window is marked as truncated and not cached', async (protocol, model, frames) => {
        const history = memoryHistory()
        const settings = memorySettings(settingsFor(protocol, model, { mode: 'provider-default' }))
        const translationCache = createTranslationResultCache(fakeStorageArea())
        const { fetch, calls } = recordingFetch(() => streamResponse([...frames]))
        for (const requestId of ['r1', 'r2']) {
            const port = new FakePort()
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings, fetch, history, historySurface: 'workbench', translationCache })
            port.receive(start(requestId))
            expect(await port.waitForTerminal(requestId)).toMatchObject({ type: 'translation.completed', payload: { text: '截断', truncated: true } })
        }
        expect(calls).toHaveLength(2)
        expect(history.items[0]).toMatchObject({ result: '截断', resultTruncated: true })
    })

    it('a Gemini safety finish and an OpenAI content_filter finish map to the same code', async () => {
        for (const [protocol, model, frames] of [
            ['gemini-generate-content', 'gemini-3.8-flash', geminiFrames(['x'], 'SAFETY')],
            ['openai-chat', 'gpt-4o-mini', sseFrames(['x'], { finish: false }).slice(0, 1).concat(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] })}\n\ndata: [DONE]\n\n`))],
            ['openai-responses', 'gpt-5.1', responsesFrames(['x'], 'refusal')],
        ] as const) {
            const port = new FakePort()
            const { fetch } = recordingFetch(() => streamResponse([...frames]))
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settingsFor(protocol, model, { mode: 'provider-default' })), fetch })
            port.receive(start())
            expect(await port.waitForTerminal('r1'), protocol).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONTENT_BLOCKED' } } })
        }
    })

    it('drives an OpenAI Responses provider: /responses, Bearer, store: false, instructions, reasoning.effort, no key in the port', async () => {
        const port = new FakePort()
        const history = memoryHistory()
        const { fetch, calls } = recordingFetch(() => streamResponse(responsesFrames(['你', '好'])))
        const settings = settingsFor('openai-responses', 'gpt-5.1', { mode: 'effort', value: 'low' })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), catalogs: packagedCatalogs, fetch, history, historySurface: 'workbench' })
        port.receive(start())
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.completed', payload: { text: '你好', usage: { inputTokens: 5, outputTokens: 2 } } })
        expect(calls[0]?.url).toBe('https://api.example.com/v1/responses')
        const headers = calls[0]?.init?.headers as Record<string, string>
        expect(headers.Authorization).toBe('Bearer secret-key-value')
        expect(headers['api-key']).toBeUndefined()
        const body = JSON.parse(calls[0]?.init?.body as string) as Record<string, unknown>
        expect(body).toMatchObject({ model: 'gpt-5.1', stream: true, store: false, reasoning: { effort: 'low' } })
        expect(typeof body.instructions).toBe('string')
        expect((body.input as { role: string }[]).map((m) => m.role)).toEqual(['user'])
        for (const field of ['messages', 'reasoning_effort', 'stream_options', 'previous_response_id', 'tools', 'text', 'include']) expect(body).not.toHaveProperty(field)
        expect(body.reasoning).not.toHaveProperty('summary')
        expect(JSON.stringify(port.posted)).not.toContain('secret-key-value')
        expect(port.posted.find((m) => m.type === 'translation.resolved')).toMatchObject({ payload: { modelId: 'gpt-5.1', effectivePreferences: { reasoning: { mode: 'effort', value: 'low' } }, warnings: [] } })
        expect(history.items).toHaveLength(1)
    })

    it('a Responses output-limit stop completes as truncated, a disabled selection sends reasoning.effort none, and the Azure dialect sends api-key', async () => {
        const port = new FakePort()
        const events: string[] = []
        const { fetch, calls } = recordingFetch(() => streamResponse(responsesFrames(['截断'], 'max_output_tokens')))
        const azure = settingsFor('openai-responses', 'gpt-5.1', { mode: 'disabled' })
        Object.assign(azure.providers[0]!, { dialect: 'azure', baseUrl: 'https://my-res.openai.azure.com/openai/v1' })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME,
            settings: memorySettings(azure), catalogs: packagedCatalogs, fetch,
            log: (event) => events.push(`${event.event}${event.protocol ? `:${event.protocol}` : ''}`),
        })
        port.receive(start())
        expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed', payload: { text: '截断', truncated: true } })
        expect(events).toContain('translation.truncated:openai-responses')
        expect(events).toContain('translation.capabilities-resolved:openai-responses')
        expect(calls[0]?.url).toBe('https://my-res.openai.azure.com/openai/v1/responses')
        const headers = calls[0]?.init?.headers as Record<string, string>
        expect(headers['api-key']).toBe('secret-key-value')
        expect(headers.Authorization).toBeUndefined()
        expect(JSON.parse(calls[0]?.init?.body as string)).toMatchObject({ reasoning: { effort: 'none' }, store: false })
    })

    it('a Responses-only model on the Chat Completions protocol is reported as model-requires-responses', async () => {
        const port = new FakePort()
        const body = JSON.stringify({ error: { message: 'This model is only supported in v1/responses and not in v1/chat/completions.', type: 'invalid_request_error', param: 'model', code: null } })
        const { fetch } = recordingFetch(() => new Response(body, { status: 404, headers: { 'content-type': 'application/json' } }))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settingsFor('openai-chat', 'gpt-5.4-pro', { mode: 'provider-default' })), fetch })
        port.receive(start())
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'model-requires-responses', status: 404, retryable: false } } })
        expect(JSON.stringify(terminal)).not.toContain('v1/chat/completions')
    })

    it('an output-limit stop still completes and is logged as truncated with the protocol', async () => {
        const port = new FakePort()
        const events: string[] = []
        const { fetch } = recordingFetch(() => streamResponse(anthropicFrames(['截断'], 'max_tokens')))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME,
            settings: memorySettings(settingsFor('anthropic-messages', 'claude-haiku-4-5', { mode: 'provider-default' })),
            fetch,
            log: (event) => events.push(`${event.event}${event.protocol ? `:${event.protocol}` : ''}`),
        })
        port.receive(start())
        expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed', payload: { text: '截断', truncated: true } })
        expect(events).toContain('translation.truncated:anthropic-messages')
    })

    it('an invalid Gemini key (400 API_KEY_INVALID) is AUTH_INVALID', async () => {
        const port = new FakePort()
        const body = JSON.stringify({ error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } })
        const { fetch } = recordingFetch(() => new Response(body, { status: 400 }))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settingsFor('gemini-generate-content', 'gemini-2.5-flash', { mode: 'provider-default' })), fetch })
        port.receive(start())
        const terminal = await port.waitForTerminal('r1')
        expect(terminal).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'AUTH_INVALID', status: 400 } } })
        expect(JSON.stringify(terminal)).not.toContain('API key not valid')
    })

    it('an empty key is accepted on the compatible dialects but not on the vendor endpoint', async () => {
        const bearer = settingsFor('anthropic-messages', 'claude-opus-5', { mode: 'provider-default' })
        Object.assign(bearer.providers[0]!, { dialect: 'custom-bearer', baseUrl: 'http://localhost:8080', apiKey: '' })
        const port = new FakePort()
        const { fetch, calls } = recordingFetch(() => streamResponse(anthropicFrames(['ok'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(bearer), fetch })
        port.receive(start())
        expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed' })
        const headers = calls[0]?.init?.headers as Record<string, string>
        expect(headers.Authorization).toBeUndefined()
        expect(headers['x-api-key']).toBeUndefined()

        const azure = settingsFor('openai-chat', 'gpt-4o-mini', { mode: 'provider-default' })
        Object.assign(azure.providers[0]!, { dialect: 'azure', baseUrl: 'http://localhost:8080', apiKey: '' })
        const azurePort = new FakePort()
        const azureFetch = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        handleTranslationPort(azurePort, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(azure), fetch: azureFetch.fetch })
        azurePort.receive(start())
        expect(await azurePort.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed' })

        const standard = settingsFor('openai-chat', 'gpt-4o-mini', { mode: 'provider-default' })
        standard.providers[0]!.apiKey = ''
        const standardPort = new FakePort()
        const standardFetch = recordingFetch(() => streamResponse(sseFrames(['ok'])))
        handleTranslationPort(standardPort, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(standard), fetch: standardFetch.fetch })
        standardPort.receive(start())
        expect(await standardPort.waitForTerminal('r1')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'api-key-missing' } } })
        expect(standardFetch.calls).toHaveLength(0)
    })
})


describe('action display intent stays outside provider requests', () => {
    const protocols = [
        { protocol: 'openai-chat', model: 'gpt-4o-mini', frames: () => sseFrames(['**Raw result**']) },
        { protocol: 'openai-responses', model: 'gpt-5.1', frames: () => responsesFrames(['**Raw result**']) },
        { protocol: 'anthropic-messages', model: 'claude-opus-5', frames: () => anthropicFrames(['**Raw result**']) },
        { protocol: 'gemini-generate-content', model: 'gemini-3.8-flash', frames: () => geminiFrames(['**Raw result**']) },
    ] as const
    for (const kind of ['builtin', 'custom', 'dictionary', 'contextual'] as const) {
        it.each(protocols)(kind + ' has identical compiled bodies for all formats over $protocol', async ({ protocol, model, frames }) => {
            const bodies: unknown[] = []
            for (const format of ['inherit', 'text', 'markdown'] as const) {
                const settings = structuredClone(settingsFor(protocol, model, { mode: 'provider-default' }))
                settings.vocabulary = { dictionaryMode: kind === 'dictionary', autoCollect: false, highlight: false }
                const actionId = kind === 'custom' ? 'custom-display' : 'translate'
                if (kind === 'custom') settings.actions.push({ id: actionId, name: 'Custom display', kind: 'custom', outputRenderingFormat: format, systemTemplate: 'Explain in {{target}}.', userTemplate: '{{text}}', overrides: [] })
                settings.actions.find(action => action.id === actionId)!.outputRenderingFormat = format
                const port = new FakePort(), history = memoryHistory()
                const { fetch, calls } = recordingFetch(() => streamResponse(frames()))
                handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch, history, historySurface: 'workbench' })
                const text = kind === 'dictionary' ? 'bank' : kind === 'contextual' ? 'The bank is open.' : 'A full original passage.'
                port.receive({ ...start(), payload: { text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId, outputRenderingFormat: format === 'text' ? 'markdown' : 'text', ...(kind === 'contextual' ? { contextualLookup: { start: 4, end: 8 } } : {}) } })
                await port.waitForTerminal('r1')
                expect(calls).toHaveLength(1)
                bodies.push(JSON.parse(calls[0]!.init!.body as string))
                expect(port.posted.find(message => message.type === 'translation.resolved')).toMatchObject({ payload: { outputRenderingFormat: format } })
                expect(history.items[0]).toMatchObject({ result: '**Raw result**', outputRenderingFormat: format, actionId })
                const source = port.posted.findIndex(message => message.type === 'translation.resolved')
                const delta = port.posted.findIndex(message => message.type === 'translation.delta')
                expect(source).toBeGreaterThanOrEqual(0)
                expect(delta).toBeGreaterThan(source)
            }
            expect(bodies[1]).toEqual(bodies[0])
            expect(bodies[2]).toEqual(bodies[0])
            expect(JSON.stringify(bodies)).not.toContain('outputRenderingFormat')
        })
    }
    it('captures one scalar from this Settings load before asynchronous catalog or streaming changes', async () => {
        const loaded = structuredClone(TEST_SETTINGS)
        loaded.actions[0]!.outputRenderingFormat = 'text'
        const settings = memorySettings(loaded)
        let loads = 0
        settings.load = async () => { loads += 1; return loaded }
        const catalogs = async () => { loaded.actions[0]!.outputRenderingFormat = 'markdown'; return {} }
        const port = new FakePort(), history = memoryHistory()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings, catalogs, fetch: async () => streamResponse(sseFrames(['body'])), history, historySurface: 'workbench' })
        port.receive(start('first'))
        await port.waitForTerminal('first')
        expect(loads).toBe(1)
        expect(port.posted.find(message => message.type === 'translation.resolved')).toMatchObject({ payload: { outputRenderingFormat: 'text' } })
        expect(history.items[0]?.outputRenderingFormat).toBe('text')
        port.receive(start('retry'))
        await port.waitForTerminal('retry')
        expect(loads).toBe(2)
        expect(history.items).toHaveLength(1)
        expect(history.items[0]?.outputRenderingFormat).toBe('markdown')
    })
})
