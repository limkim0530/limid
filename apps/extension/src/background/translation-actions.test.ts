import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import { describe, expect, it } from 'vitest'
import { FakePort, memorySettings, packagedCatalogs, sseFrames, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import { handleTranslationPort } from './translation-port-handler'

const start = (requestId: string, modelId: string, actionId = 'translate') => ({ version: 1, type: 'translation.start', requestId, payload: { text: 'Hello', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'p1', modelId, actionId } })

describe('model and Action routing', () => {
    it('uses the selected model and scopes Action overrides to that model', async () => {
        const settings = structuredClone(TEST_SETTINGS)
        settings.providers[0]!.models.push({ id: 'o3-mini', generationPreferences: { reasoning: { mode: 'effort', value: 'high' } } })
        settings.actions.find((action) => action.id === 'summarize')!.overrides = [{ providerId: 'p1', modelId: 'o3-mini', generationPreferences: { reasoning: { mode: 'effort', value: 'low' } } }]
        const requests: Record<string, unknown>[] = []
        const port = new FakePort()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), catalogs: packagedCatalogs, fetch: async (_url, init) => {
            if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
            requests.push(JSON.parse(init.body) as Record<string, unknown>)
            return streamResponse(sseFrames(['Done']))
        } })
        port.receive(start('a', 'o3-mini', 'summarize'))
        await port.waitForTerminal('a')
        port.receive(start('b', 'gpt-4o-mini', 'summarize'))
        await port.waitForTerminal('b')
        expect(requests[0]).toMatchObject({ model: 'o3-mini', reasoning_effort: 'low' })
        expect(requests[0]?.messages).toEqual([{ role: 'system', content: expect.stringContaining('Write a summary of the text') as string }, { role: 'user', content: 'Hello' }])
        expect(requests[1]).toMatchObject({ model: 'gpt-4o-mini' })
        expect(requests[1]).not.toHaveProperty('reasoning_effort')
        expect(port.posted.find((message) => message.type === 'translation.resolved' && message.requestId === 'a')).toMatchObject({ payload: { outputRenderingFormat: 'inherit' as const, providerId: 'p1', modelId: 'o3-mini', actionId: 'summarize', effectivePreferences: { reasoning: { mode: 'effort', value: 'low' } } } })
    })

    it('rejects missing models/actions before issuing a network request', async () => {
        const port = new FakePort()
        let calls = 0
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), fetch: async () => { calls++; return streamResponse(sseFrames(['Unexpected'])) } })
        port.receive(start('missing-model', 'absent'))
        port.receive(start('missing-action', 'gpt-4o-mini', 'absent'))
        expect(await port.waitForTerminal('missing-model')).toMatchObject({ payload: { error: { code: 'CONFIG_INVALID' } } })
        expect(await port.waitForTerminal('missing-action')).toMatchObject({ payload: { error: { code: 'CONFIG_INVALID' } } })
        expect(calls).toBe(0)
    })

    it('returns warnings/effective preferences for an unknown model without leaking secrets', async () => {
        const settings = structuredClone(TEST_SETTINGS)
        settings.providers[0]!.models.push({ id: 'unknown', generationPreferences: { reasoning: { mode: 'effort', value: 'high' }, temperature: 1 } })
        const port = new FakePort()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), fetch: async () => streamResponse(sseFrames(['Done'])) })
        port.receive(start('r', 'unknown'))
        await port.waitForTerminal('r')
        const resolved = port.posted.find((message) => message.type === 'translation.resolved')
        expect(resolved).toMatchObject({ payload: { effectivePreferences: { reasoning: { mode: 'provider-default' } } } })
        if (resolved?.type !== 'translation.resolved') throw new Error('No resolved preferences event')
        expect(resolved.payload.warnings.map((warning) => warning.code)).toContain('UNSUPPORTED_OPTION')
        expect(JSON.stringify(port.posted)).not.toContain('sk-test-secret')
        expect(JSON.stringify(port.posted)).not.toContain('api.example.com')
    })
})
