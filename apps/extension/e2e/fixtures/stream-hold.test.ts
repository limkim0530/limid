import { expect, it, vi } from 'vitest'
import { startFixtureServer, type FixtureProtocol, type FixtureServer } from './fixture-server'
import { createStreamHold } from './stream-hold'

const protocols: FixtureProtocol[] = ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini-generate-content']
const request = (server: FixtureServer, protocol: FixtureProtocol, key: string, signal?: AbortSignal) => fetch(server.baseUrl + {
    'openai-chat': '/v1/chat/completions', 'openai-responses': '/v1/responses', 'anthropic-messages': '/v1/messages', 'gemini-generate-content': '/v1beta/models/test:streamGenerateContent',
}[protocol], {
    method: 'POST', signal: signal ?? null,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-api-key': key, 'x-goog-api-key': key },
    body: JSON.stringify({ messages: [{ role: 'system', content: 'Controlled fixture' }, { role: 'user', content: 'A long controlled source. '.repeat(20) }] }),
})

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, predicate: (text: string) => boolean): Promise<string> {
    const decoder = new TextDecoder()
    let text = ''
    while (!predicate(text)) {
        const next = await reader.read()
        if (next.done) throw new Error('Stream ended before its observed delta')
        text += decoder.decode(next.value, { stream: true })
    }
    return text
}

const streams = [
    ...protocols.map(protocol => ({ protocol, key: 'sk-ok', marker: '敏捷' })),
    ...['sk-rich', 'sk-inline', 'sk-context', 'sk-output', 'sk-generation', 'sk-word', 'sk-session', 'sk-hover'].map(key => ({ protocol: 'openai-chat' as const, key, marker: key === 'sk-rich' ? 'E=mc' : key === 'sk-context' || key === 'sk-generation' ? 'Ordinary parent' : key === 'sk-session' ? 'Result for' : key === 'sk-hover' ? 'Careful' : key === 'sk-output' ? 'Action output' : key === 'sk-word' ? 'serendipity' : 'Word:' })),
]

it.each(streams)('holds and advances $protocol/$key by an observed delta, then releases the actual HTTP stream', async ({ protocol, key, marker }) => {
    const server = await startFixtureServer(), release = server.holdNextStream()
    try {
        const response = await request(server, protocol, key), reader = response.body!.getReader()
        await readUntil(reader, text => text.includes(marker))
        expect(server.requests[0]?.completed).toBe(false)
        await release.advance()
        await readUntil(reader, text => text.length > 0)
        expect(server.requests[0]?.completed).toBe(false)
        release()
        while (!(await reader.read()).done) { /* Drain until the real terminal event. */ }
        expect(server.requests[0]).toMatchObject({ completed: true, aborted: false })
    } finally { release(); await server.close() }
})

it.each(protocols)('disconnecting a held %s request releases its pending advance', async protocol => {
    const server = await startFixtureServer(), release = server.holdNextStream(), controller = new AbortController()
    try {
        const response = await request(server, protocol, 'sk-ok', controller.signal), reader = response.body!.getReader()
        await readUntil(reader, text => text.includes('敏捷'))
        controller.abort()
        await vi.waitFor(() => expect(server.requests[0]?.aborted).toBe(true))
        await expect(release.advance()).rejects.toThrow('released or disconnected')
    } finally { release(); await server.close() }
})

it.each(protocols)('a %s before-response hold is explicit and a released pending hold cannot leak into another request', async protocol => {
    const server = await startFixtureServer(), discarded = server.holdNextStream()
    discarded()
    const release = server.holdNextStream('before-response')
    try {
        const pending = request(server, protocol, 'sk-ok')
        await vi.waitFor(() => expect(server.requests).toHaveLength(1))
        expect(server.requests[0]?.completed).toBe(false)
        release()
        await (await pending).text()
        expect(server.requests[0]).toMatchObject({ completed: true, aborted: false })
    } finally { release(); await server.close() }
})

it('closing a hold rejects an in-flight delta advance and releases its barrier exactly once', async () => {
    const onRelease = vi.fn(), hold = createStreamHold(false, onRelease)
    hold.observedDelta()
    const next = hold.advance(), rejected = expect(next).rejects.toThrow('Stream closed before the requested delta')
    const barrier = hold.wait
    hold.release(); hold.release()
    await rejected; await barrier
    expect(onRelease).toHaveBeenCalledOnce()
})

it.each(protocols)('a held %s HTTP failure still closes and releases the hold', async protocol => {
    const server = await startFixtureServer(), release = server.holdNextStream()
    try {
        const response = await request(server, protocol, 'sk-401')
        expect(response.status).toBe(protocol === 'gemini-generate-content' ? 400 : 401)
        await response.text()
        await vi.waitFor(() => expect(server.requests[0]).toMatchObject({ completed: true, aborted: false }))
        await expect(release.advance()).rejects.toThrow('released or disconnected')
    } finally { release(); await server.close() }
})
