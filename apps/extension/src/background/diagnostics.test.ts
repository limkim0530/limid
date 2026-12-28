import { DIAGNOSTICS_STORAGE_KEY, MAX_DIAGNOSTICS, type DiagnosticRecord } from '@limid/contracts/diagnostics'
import type { PublicError } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { FakePort, memorySettings, TEST_SETTINGS, TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import { createSessionDiagnostics } from './diagnostics'
import { handleTranslationPort } from './translation-port-handler'

const flush = async (): Promise<void> => { for (let index = 0; index < 30; index++) await Promise.resolve() }
const error: PublicError = { code: 'AUTH_INVALID', message: 'Rejected sk-secret at https://api.example.com', retryable: false, status: 401, reason: 'auth-invalid' }

function session(initial: Record<string, unknown> = {}) {
    let data = initial
    let time = 0
    const area = {
        get: vi.fn(async (key: string) => structuredClone({ [key]: data[key] })),
        set: vi.fn(async (items: Record<string, unknown>) => { data = { ...data, ...structuredClone(items) } }),
    }
    return { area, log: createSessionDiagnostics(area, () => ++time), records: async () => { await flush(); return (data[DIAGNOSTICS_STORAGE_KEY] ?? []) as DiagnosticRecord[] } }
}

describe('createSessionDiagnostics', () => {
    it('keeps the code, sub-code, status, protocol and duration, but not the message', async () => {
        const { log, records } = session()
        log({ event: 'translation.failed', requestId: 'r1', error, protocol: 'openai-chat', durationMs: 812 })
        expect(await records()).toEqual([{ at: 1, text: 'translation.failed AUTH_INVALID auth-invalid HTTP 401 openai-chat', ms: 812 }])
    })

    it.each(['The selected text', '选中的文字', 'line\nbreak', 'a'.repeat(301)])('drops a detail that could be text: %j', async (detail) => {
        const { log, records } = session()
        log({ event: 'x', detail })
        expect(await records()).toEqual([{ at: 1, text: 'x' }])
    })

    it('keeps short technical details', async () => {
        const { log, records } = session()
        log({ event: 'interface.failed', detail: 'options,TypeError,options-Bc_1.js:1:204' })
        expect((await records())[0]?.text).toBe('interface.failed options,TypeError,options-Bc_1.js:1:204')
    })

    it('counts a repeated failure instead of filling the list with it', async () => {
        const { log, records } = session()
        for (const event of ['a', 'a', 'a', 'b', 'a']) log({ event })
        expect(await records()).toEqual([{ at: 3, text: 'a', count: 3 }, { at: 4, text: 'b' }, { at: 5, text: 'a' }])
    })

    it('loses nothing when many arrive at once, and keeps the latest', async () => {
        const { log, records } = session()
        for (let index = 0; index < MAX_DIAGNOSTICS + 5; index++) log({ event: `e${index}` })
        await vi.waitFor(async () => expect((await records()).at(-1)?.text).toBe(`e${MAX_DIAGNOSTICS + 4}`))
        expect(await records()).toHaveLength(MAX_DIAGNOSTICS)
        expect((await records())[0]?.text).toBe('e5')
    })

    it('goes on after a write that failed, and replaces a value it cannot use', async () => {
        const { area, log, records } = session({ [DIAGNOSTICS_STORAGE_KEY]: 'broken' })
        area.set.mockRejectedValueOnce(new Error('quota'))
        log({ event: 'lost' })
        log({ event: 'kept' })
        expect((await records()).map(({ text }) => text)).toEqual(['kept'])
    })

    it('has nothing of the text, key, address, model or provider answer of a failed translation', async () => {
        const { log, records } = session()
        const port = new FakePort()
        const fetch = async (): Promise<Response> => new Response(JSON.stringify({ error: { message: 'Bad key sk-test-secret for: Private words', type: 'invalid_request_error' } }), { status: 401, headers: { 'content-type': 'application/json' } })
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch, log })
        port.receive({ version: 1, type: 'translation.start', requestId: 'r1', payload: { text: 'Private words', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } })
        expect(await port.waitForTerminal('r1')).toMatchObject({ type: 'translation.failed' })
        const failure = (await records()).find(({ text }) => text.startsWith('translation.failed'))
        expect(failure?.text).toMatch(/^translation\.failed AUTH_INVALID .*HTTP 401 openai-chat$/)
        expect(failure?.ms).toEqual(expect.any(Number))
        const { name, baseUrl, apiKey, defaultModelId } = TEST_SETTINGS.providers[0]!
        for (const secret of ['Private', 'Bad key', name, new URL(baseUrl).hostname, apiKey, defaultModelId]) expect(JSON.stringify(await records())).not.toContain(secret)
    })
})
