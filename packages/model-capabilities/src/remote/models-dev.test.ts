import { describe, expect, it } from 'vitest'
import { PROVIDER_PROTOCOLS } from '@limid/contracts'
import { resolveCapabilities } from '../resolve-capabilities'
import { FIRST_PARTY_PROVIDERS, mapModelsDevCatalog, MODELS_DEV_URL } from './models-dev'
import sample from './models-dev.sample.json'

const fetchedAt = '2026-09-19T08:00:00.000Z'

function mapped() {
    const result = mapModelsDevCatalog(sample, { fetchedAt, etag: '"c074ef4ff75fe1b7f320d710fc02f2f0"' })
    if (!result.ok) throw new Error(result.issues.join('\n'))
    return result
}

const entry = (protocol: 'openai-chat' | 'openai-responses' | 'anthropic-messages' | 'gemini-generate-content', id: string) => {
    const found = mapped().snapshot.catalog.entries.find((item) => item.protocol === protocol && item.modelPattern === id)
    if (!found) throw new Error(`${protocol} ${id} was not mapped`)
    return found
}
const absent = (id: string, protocol?: 'openai-chat' | 'openai-responses') => mapped().snapshot.catalog.entries.every((item) => item.modelPattern !== id || (protocol !== undefined && item.protocol !== protocol))

describe('mapModelsDevCatalog', () => {
    it('produces a valid snapshot dated by the fetch time and keeps only first-party, text, chat-capable models', () => {
        const result = mapped()
        expect(MODELS_DEV_URL).toBe('https://models.dev/api.json')
        expect(result.snapshot.source).toBe('models.dev')
        expect(result.snapshot.catalog.catalogVersion).toBe('2026-09-19')
        expect(result.snapshot.catalog.publishedAt).toBe(fetchedAt)
        expect(result.snapshot.fetchedAt).toBe(fetchedAt)
        expect(result.snapshot.etag).toBe('"c074ef4ff75fe1b7f320d710fc02f2f0"')
        expect(result.kept).toBe(result.snapshot.catalog.entries.length)
        expect(result.skipped).toBeGreaterThan(0)
        // Exact ids only; the mapper never synthesises wildcards.
        expect(result.snapshot.catalog.entries.every((item) => !item.modelPattern.includes('*'))).toBe(true)
        // Sorted within each provider so the output is independent of the JSON key order.
        const ids = result.snapshot.catalog.entries.map((item) => `${item.protocol}:${item.modelPattern}`)
        expect(new Set(ids).size).toBe(ids.length)
    })

    it('the whole frozen sample maps to a stable catalog', () => {
        expect(mapped().snapshot.catalog.entries).toMatchSnapshot()
    })

    it('skips non-text ids, tiny or missing output limits, invalid ids, resellers and non-first-party keys', () => {
        for (const id of ['text-embedding-3-small', 'gpt-image-1', 'gpt-realtime-2.1', 'gemini-embedding-001', 'veo-3.1-generate-preview', 'gemini-3.1-flash-image', 'gemini-2.5-flash-preview-tts', 'lyria-3-pro-preview']) {
            expect(absent(id), id).toBe(true)
        }
        expect(absent('tiny-output-test')).toBe(true)
        expect(absent('no-limit-test')).toBe(true)
        expect(absent('Bad Id!')).toBe(true)
        expect(absent('qwen/qwen3.7-max')).toBe(true) // openrouter is not a first-party key
        expect(mapped().snapshot.catalog.entries.every((item) => !item.modelPattern.startsWith('MiniMax'))).toBe(true)
        expect(absent('tongyi-intent-detect-v3')).toBe(true) // DashScope key, non-Qwen id
    })

    it('skips OpenAI Responses-only models on the Chat row but keeps deprecated ones', () => {
        expect(absent('gpt-5.4-pro', 'openai-chat')).toBe(true)
        expect(absent('o3-pro', 'openai-chat')).toBe(true)
        expect(absent('gpt-5.3-codex', 'openai-chat')).toBe(true)
        expect(entry('openai-chat', 'gpt-5.2-chat-latest').reasoning.kind).toBe('effort') // status: deprecated, still listed
        expect(entry('openai-chat', 'o4-mini').reasoning).toMatchObject({ kind: 'effort', values: ['low', 'medium', 'high'] })
    })

    it('maps every OpenAI text model to a Responses entry as well, including the Responses-only ones', () => {
        const chat = mapped().snapshot.catalog.entries.filter((item) => item.protocol === 'openai-chat')
        const responses = mapped().snapshot.catalog.entries.filter((item) => item.protocol === 'openai-responses' && !item.modelPattern.startsWith('grok'))
        // Every OpenAI Chat entry has a Responses twin; the twins add the pro / codex models the Chat row skips.
        const chatOpenAI = chat.filter((item) => sample.openai.models[item.modelPattern as keyof typeof sample.openai.models] !== undefined).map((item) => item.modelPattern)
        const responsesIds = responses.map((item) => item.modelPattern)
        for (const id of chatOpenAI) expect(responsesIds, id).toContain(id)
        expect(responsesIds).toEqual(expect.arrayContaining(['gpt-5.4-pro', 'o3-pro', 'gpt-5.3-codex']))
        expect(responses.length).toBe(chatOpenAI.length + 3)
        // Besides OpenAI only Grok feeds this row (rule table below): no DeepSeek, Kimi, GLM or Qwen twins.
        expect(responses.some((item) => /deepseek|kimi|glm|qwen|qwq/i.test(item.modelPattern))).toBe(false)
        // The same ladder, spelled for the Responses API; temperature and limits as published.
        expect(entry('openai-responses', 'gpt-5.4-pro')).toMatchObject({
            reasoning: { kind: 'effort', values: ['medium', 'high', 'xhigh'], defaultValue: 'medium', canDisable: false },
            temperature: { supported: false },
            maxOutputTokens: { min: 1, max: 128_000 },
            parameterStyle: 'openai-responses.reasoning-effort',
        })
        expect(entry('openai-responses', 'gpt-5.3-codex')).toMatchObject({ reasoning: { values: ['none', 'low', 'medium', 'high', 'xhigh'], defaultValue: 'medium', canDisable: true }, temperature: { supported: true, max: 2 }, parameterStyle: 'openai-responses.reasoning-effort' })
        expect(entry('openai-responses', 'gpt-5.6').reasoning).toEqual(entry('openai-chat', 'gpt-5.6').reasoning)
        expect(entry('openai-responses', 'gpt-4o')).toMatchObject({ reasoning: { kind: 'unsupported' }, parameterStyle: 'none' })
        expect(entry('openai-responses', 'gpt-4o').constraints).toBeUndefined()
        expect(responses.every((item) => item.parameterStyle === 'none' || item.parameterStyle === 'openai-responses.reasoning-effort')).toBe(true)
    })

    it('de-duplicates by id in first-party priority order', () => {
        // glm-5.2 is listed by zhipuai, zai and alibaba-cn; zhipuai wins (effort ladder, not a resale profile).
        const glm52 = mapped().snapshot.catalog.entries.filter((item) => item.modelPattern === 'glm-5.2')
        expect(glm52).toHaveLength(1)
        expect(glm52[0]?.reasoning).toMatchObject({ kind: 'effort', values: ['high', 'max'], defaultValue: 'high', canDisable: false })
        // kimi-k2.6 and deepseek-v4-flash are resold by alibaba-cn; only the first-party profile survives.
        expect(mapped().snapshot.catalog.entries.filter((item) => item.modelPattern === 'kimi-k2.6')).toHaveLength(1)
        expect(entry('openai-chat', 'kimi-k2.6').parameterStyle).toBe('compat.thinking-type')
        expect(entry('openai-chat', 'deepseek-v4-flash').parameterStyle).toBe('deepseek.thinking-effort')
        // qwen-plus: alibaba-cn before alibaba; both exist, one entry.
        expect(mapped().snapshot.catalog.entries.filter((item) => item.modelPattern === 'qwen-plus')).toHaveLength(1)
    })

    it('states whether each model reads pictures, and nothing when models.dev lists no input types', () => {
        for (const id of ['gpt-5.6', 'gpt-4o', 'kimi-k2.6', 'glm-5v-turbo', 'deepseek-v4-flash', 'qwen3.8-max']) expect(entry('openai-chat', id).imageInput, id).toBe(true)
        for (const id of ['deepseek-v4-pro', 'glm-5.2', 'qwen-plus']) expect(entry('openai-chat', id).imageInput, id).toBe(false)
        expect(entry('openai-responses', 'gpt-5.4-pro').imageInput).toBe(true)
        expect(entry('anthropic-messages', 'claude-opus-5').imageInput).toBe(true)
        expect(entry('gemini-generate-content', 'gemini-3.8-flash').imageInput).toBe(true)
        const model = { id: 'gpt-4o', limit: { output: 16_384 } }
        const map = (modalities?: object) => mapModelsDevCatalog({ openai: { models: { 'gpt-4o': { ...model, ...(modalities ? { modalities } : {}) } } } }, { fetchedAt })
        for (const modalities of [undefined, { output: ['text'] }]) {
            const result = map(modalities)
            expect(result.ok && result.snapshot.catalog.entries.every((item) => !('imageInput' in item))).toBe(true)
        }
    })

    describe('rule table', () => {
        it('OpenAI: effort ladder copied, default medium, disable only when `none` is listed, temperature as published and disabled while reasoning', () => {
            expect(entry('openai-chat', 'gpt-5.6')).toMatchObject({
                reasoning: { kind: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultValue: 'medium', canDisable: true },
                temperature: { supported: false },
                maxOutputTokens: { min: 1, max: 128_000 },
                parameterStyle: 'openai.reasoning-effort',
            })
            expect(entry('openai-chat', 'gpt-5.2').temperature).toEqual({ supported: true, min: 0, max: 2, defaultValue: 1 })
            expect(entry('openai-chat', 'gpt-5.2').constraints).toEqual([{ when: 'reasoning-enabled', disable: 'temperature' }])
            expect(entry('openai-chat', 'gpt-5').reasoning).toMatchObject({ values: ['minimal', 'low', 'medium', 'high'], defaultValue: 'medium', canDisable: false })
            expect(entry('openai-chat', 'gpt-4o')).toMatchObject({ reasoning: { kind: 'unsupported' }, temperature: { supported: true, max: 2 }, parameterStyle: 'none' })
        })

        it('DeepSeek: toggle + effort becomes deepseek.thinking-effort with default high', () => {
            expect(entry('openai-chat', 'deepseek-v4-flash')).toMatchObject({
                reasoning: { kind: 'effort', values: ['low', 'high', 'max'], defaultValue: 'high', canDisable: true },
                temperature: { supported: true },
                parameterStyle: 'deepseek.thinking-effort',
            })
            expect(entry('openai-chat', 'deepseek-v4-pro').reasoning).toMatchObject({ values: ['high', 'max'], defaultValue: 'high' })
        })

        it('Kimi / GLM: any toggle becomes compat.thinking-type; effort-only becomes openai.reasoning-effort with default high', () => {
            expect(entry('openai-chat', 'kimi-k2.6')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: true }, parameterStyle: 'compat.thinking-type', temperature: { supported: true } })
            // toggle + effort: the toggle wins (one control per model).
            expect(entry('openai-chat', 'kimi-k3')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: true }, parameterStyle: 'compat.thinking-type', temperature: { supported: false } })
            expect(entry('openai-chat', 'glm-5.1')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: true }, parameterStyle: 'compat.thinking-type' })
            expect(entry('openai-chat', 'glm-5.3')).toMatchObject({
                reasoning: { kind: 'effort', values: ['low', 'high', 'max'], defaultValue: 'high', canDisable: false },
                parameterStyle: 'openai.reasoning-effort',
            })
            expect(entry('openai-chat', 'glm-effort-none-test').reasoning).toMatchObject({ canDisable: true, defaultValue: 'high' })
            // `reasoning: true` with an empty option list: always-on, no control.
            expect(entry('openai-chat', 'kimi-k2.7-code')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: false }, parameterStyle: 'none' })
        })

        it.each([
            ['openai-responses', 'openai-responses.reasoning-effort'],
            ['openai-chat', 'openai.reasoning-effort'],
        ] as const)('Grok on %s: ladder as published, high by default except grok-4.3, temperature stays available', (protocol, parameterStyle) => {
            for (const id of ['grok-4.7', 'grok-4.5']) {
                expect(entry(protocol, id), id).toMatchObject({
                    reasoning: { kind: 'effort', values: ['low', 'medium', 'high', 'xhigh'], defaultValue: 'high', canDisable: false },
                    temperature: { supported: true, min: 0, max: 2, defaultValue: 1 },
                    maxOutputTokens: { min: 1, max: 500_000 },
                    imageInput: true,
                    parameterStyle,
                })
                expect(entry(protocol, id)).not.toHaveProperty('constraints')
            }
            expect(entry(protocol, 'grok-4.3').reasoning).toEqual({ kind: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh'], defaultValue: 'low', canDisable: true })
            expect(entry(protocol, 'grok-4.20-0309-reasoning')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: false }, parameterStyle: 'none' })
            expect(entry(protocol, 'grok-4.20-0309-non-reasoning')).toMatchObject({ reasoning: { kind: 'unsupported' }, parameterStyle: 'none' })
            // Its effort chooses how many agents work on the request, so it must not look like a thinking level.
            for (const id of ['grok-4.20-multi-agent-0309', 'grok-imagine-image', 'grok-imagine-video-1.5']) expect(absent(id), id).toBe(true)
        })

        it('Qwen: budget with toggle, toggle only, budget only; temperature constrained while thinking', () => {
            expect(entry('openai-chat', 'qwen3.8-max')).toMatchObject({
                reasoning: { kind: 'budget', minTokens: 0, maxTokens: 262_144, canDisable: true },
                temperature: { supported: true, max: 2 },
                constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }],
                parameterStyle: 'qwen.enable-thinking',
            })
            expect(entry('openai-chat', 'qwen-plus').reasoning).toMatchObject({ kind: 'budget', minTokens: 1_024, maxTokens: 81_920, canDisable: true })
            expect(entry('openai-chat', 'qwen-toggle-only-test')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: true }, temperature: { supported: false }, parameterStyle: 'qwen.enable-thinking' })
            expect(entry('openai-chat', 'qwen-toggle-only-test').constraints).toBeUndefined()
            expect(entry('openai-chat', 'qwen-budget-only-test').reasoning).toMatchObject({ kind: 'budget', minTokens: 1_024, maxTokens: 20_000, canDisable: false })
            expect(entry('openai-chat', 'qwen3-max')).toMatchObject({ reasoning: { kind: 'unsupported' }, parameterStyle: 'none' })
            expect(entry('openai-chat', 'qwq-plus')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: false }, parameterStyle: 'none' })
        })

        it('Anthropic: effort → adaptive (canDisable from toggle), budget → thinking-budget capped at 32 000, toggle → always-on', () => {
            expect(entry('anthropic-messages', 'claude-sonnet-5')).toMatchObject({
                reasoning: { kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'], defaultValue: 'high', canDisable: true },
                temperature: { supported: false },
                parameterStyle: 'anthropic.adaptive-effort',
            })
            expect(entry('anthropic-messages', 'claude-opus-5').reasoning).toMatchObject({ canDisable: false })
            expect(entry('anthropic-messages', 'claude-sonnet-4-6')).toMatchObject({
                reasoning: { kind: 'effort', values: ['low', 'medium', 'high', 'max'] },
                temperature: { supported: true, min: 0, max: 1, defaultValue: 1 },
                constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }],
            })
            expect(entry('anthropic-messages', 'claude-haiku-4-5-20251001')).toMatchObject({
                reasoning: { kind: 'budget', minTokens: 1_024, maxTokens: 32_000, canDisable: true },
                parameterStyle: 'anthropic.thinking-budget',
                constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }],
            })
            expect(entry('anthropic-messages', 'claude-toggle-only-test')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: false }, parameterStyle: 'none', temperature: { supported: true, max: 1 } })
            expect(entry('anthropic-messages', 'claude-toggle-only-test').constraints).toBeUndefined()
        })

        it('Gemini: effort → thinking-level with no temperature (product decision), budget → thinking-budget, toggle → always-on', () => {
            expect(entry('gemini-generate-content', 'gemini-3.8-flash')).toMatchObject({
                reasoning: { kind: 'effort', values: ['low', 'medium', 'high'], canDisable: false },
                temperature: { supported: false },
                parameterStyle: 'gemini.thinking-level',
            })
            expect(entry('gemini-generate-content', 'gemini-3.8-flash').reasoning).not.toHaveProperty('defaultValue')
            expect(entry('gemini-generate-content', 'gemini-flash-latest').parameterStyle).toBe('gemini.thinking-level')
            expect(entry('gemini-generate-content', 'gemini-2.5-pro')).toMatchObject({
                reasoning: { kind: 'budget', minTokens: 128, maxTokens: 32_768, canDisable: false },
                temperature: { supported: true, max: 2 },
                parameterStyle: 'gemini.thinking-budget',
            })
            expect(entry('gemini-generate-content', 'gemini-2.5-pro').constraints).toBeUndefined()
            expect(entry('gemini-generate-content', 'gemini-2.5-flash').reasoning).toMatchObject({ minTokens: 0, maxTokens: 24_576, canDisable: true })
            expect(entry('gemini-generate-content', 'gemini-budget-nomin-test').reasoning).toMatchObject({ minTokens: 0, maxTokens: 16_384, canDisable: true })
            expect(entry('gemini-generate-content', 'gemma-4-31b-it')).toMatchObject({ reasoning: { kind: 'toggle', canDisable: false }, parameterStyle: 'none', temperature: { supported: true } })
        })
    })

    it('rejects inputs that are not a provider map or contain no usable model', () => {
        expect(mapModelsDevCatalog(null, { fetchedAt })).toEqual({ ok: false, issues: ['<root>: expected an object keyed by provider'] })
        expect(mapModelsDevCatalog([], { fetchedAt }).ok).toBe(false)
        expect(mapModelsDevCatalog({}, { fetchedAt })).toEqual({ ok: false, issues: ['catalog: no usable model entries'] })
        expect(mapModelsDevCatalog({ openrouter: sample.openrouter }, { fetchedAt }).ok).toBe(false)
        expect(mapModelsDevCatalog({ openai: { models: { 'gpt-x': { id: 'gpt-x', reasoning: false, limit: { output: 8 } } } } }, { fetchedAt }).ok).toBe(false)
    })

    it('tolerates malformed models and unknown option types without failing the whole catalog', () => {
        const result = mapModelsDevCatalog({
            openai: { models: {
                'gpt-ok': { id: 'gpt-ok', reasoning: true, reasoning_options: [{ type: 'magic', compile: '(v)=>v' }, { type: 'effort', values: ['low'] }], temperature: true, limit: { output: 4096 }, modalities: { output: ['text'] }, extra: 1 },
                'broken': 'not-an-object',
                'no-id': { reasoning: true },
            } },
        }, { fetchedAt })
        expect(result.ok).toBe(true)
        if (!result.ok) return
        // One usable OpenAI model yields a Chat and a Responses entry; the two malformed ones are skipped on both rows.
        expect(result.kept).toBe(2)
        expect(result.skipped).toBe(4)
        expect(result.snapshot.catalog.entries[0]).toMatchObject({ modelPattern: 'gpt-ok', protocol: 'openai-chat', reasoning: { kind: 'effort', values: ['low'], defaultValue: 'low' } })
        expect(result.snapshot.catalog.entries[1]).toMatchObject({ modelPattern: 'gpt-ok', protocol: 'openai-responses', parameterStyle: 'openai-responses.reasoning-effort' })
        expect(JSON.stringify(result.snapshot)).not.toContain('compile')
    })

    it('covers every protocol with at least one first-party key', () => {
        for (const protocol of PROVIDER_PROTOCOLS) expect(FIRST_PARTY_PROVIDERS[protocol].length).toBeGreaterThan(0)
    })

    it('resolves as the catalog a user refreshed: Responses-only models get no Chat twin and the other way round', () => {
        const catalogs = { refreshed: mapped().snapshot }
        const gpt56 = resolveCapabilities({ protocol: 'openai-chat', modelId: 'gpt-5.6', catalogs })
        expect(gpt56.source).toEqual({ kind: 'remote', catalogVersion: '2026-09-19', fetchedAt })
        expect(gpt56.capabilities.reasoning).toMatchObject({ values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] })
        expect(resolveCapabilities({ protocol: 'openai-chat', modelId: 'glm-5.3', catalogs }).capabilities.parameterStyle).toBe('openai.reasoning-effort')
        expect(resolveCapabilities({ protocol: 'openai-chat', modelId: 'kimi-k9', catalogs }).isUnknownModel).toBe(true)
        expect(resolveCapabilities({ protocol: 'openai-responses', modelId: 'gpt-5.4-pro', catalogs }).capabilities).toMatchObject({ parameterStyle: 'openai-responses.reasoning-effort', reasoning: { values: ['medium', 'high', 'xhigh'] } })
        expect(resolveCapabilities({ protocol: 'openai-chat', modelId: 'gpt-5.4-pro', catalogs }).isUnknownModel).toBe(true)
        expect(resolveCapabilities({ protocol: 'openai-responses', modelId: 'deepseek-v4-flash', catalogs }).isUnknownModel).toBe(true)
    })
})
