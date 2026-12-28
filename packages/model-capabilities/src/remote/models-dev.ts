import {
    MODEL_PATTERN_REGEX,
    remoteCatalogSnapshotSchema,
    type ModelCapabilitiesV1,
    type ProviderProtocol,
    type RemoteCatalogSnapshot,
} from '@limid/contracts'
import * as z from 'zod/mini'
import { normalizeModelId } from '../match-model'

/**
 * models.dev → `RemoteCapabilityCatalogV1` mapper.
 *
 * Pure data → data. The catalog only ever *selects* a `parameterStyle` that
 * already has a compiler branch; no field name, code or default reaches the
 * request from here. Everything models.dev says that the rule table below does
 * not mention is ignored. The frozen sample in `models-dev.sample.json` covers
 * every row of the table and every skip rule.
 */

export const MODELS_DEV_URL = 'https://models.dev/api.json'

/**
 * First-party provider keys, per protocol, in priority order. Within one protocol the first key that lists an id wins
 * (`glm-5.2` comes from `zhipuai`, not from the `alibaba-cn` resale entry). Resellers (`@ai-sdk/openai-compatible`
 * aggregators such as OpenRouter or SiliconFlow) are not read: their ids already resolve through the first-party entry
 * when a user configures them on a `custom` dialect. `xai` spells its effort like OpenAI on both protocols. `mistral`
 * is left out because its wire format was not verified; `minimax` publishes an Anthropic-protocol endpoint whose
 * thinking switch is outside the two Anthropic styles. DeepSeek's and DashScope's Responses endpoints use
 * `reasoning.effort` ladders that differ from their Chat profiles and were not verified.
 */
export const FIRST_PARTY_PROVIDERS: Readonly<Record<ProviderProtocol, readonly string[]>> = {
    'openai-chat': ['openai', 'deepseek', 'moonshotai', 'zhipuai', 'zai', 'alibaba-cn', 'alibaba', 'xai'],
    'openai-responses': ['openai', 'xai'],
    'anthropic-messages': ['anthropic'],
    'gemini-generate-content': ['google'],
}

/** Non-text or non-chat models by id; `modalities.output` and `limit.output` are checked as well. */
const MODEL_ID_BLACKLIST = /embed|tts|image|video|realtime|live|audio|asr|ocr|veo|lyria|imagen|moderation|omni/i

/** Only Qwen-family ids are read from the DashScope keys; the rest are resale entries of other first-party vendors. */
const DASHSCOPE_ID_ALLOW = /^(qwen|qwq|qvq)/i

/** OpenAI's `-pro` and codex models only accept `/v1/responses`; they get no Chat Completions entry but a Responses one. */
const OPENAI_RESPONSES_ONLY = /-pro$|codex/i

/** The effort of Grok's multi-agent models sets how many agents work on a request, not how deeply they think. */
const GROK_MULTI_AGENT = /multi-agent/i

const MIN_OUTPUT_TOKENS = 256
/** Product cap for Anthropic thinking budgets. */
const ANTHROPIC_BUDGET_CAP = 32_000
const QWEN_BUDGET_MIN = 1_024
/** DashScope default thinking budget; also the fallback when a budget option omits `max`. */
const DEFAULT_BUDGET_MAX = 38_912
const ANTHROPIC_BUDGET_MIN = 1_024

const reasoningOptionSchema = z.discriminatedUnion('type', [
    z.looseObject({ type: z.literal('effort'), values: z.array(z.string().check(z.minLength(1), z.maxLength(64))).check(z.maxLength(16)) }),
    z.looseObject({ type: z.literal('toggle') }),
    z.looseObject({ type: z.literal('budget_tokens'), min: z.optional(z.int().check(z.minimum(0))), max: z.optional(z.int().check(z.minimum(1))) }),
])

/** Only the fields the rule table reads; unknown option types and fields are ignored. */
const modelSchema = z.looseObject({
    id: z.string().check(z.minLength(1), z.maxLength(200)),
    reasoning: z.optional(z.boolean()),
    reasoning_options: z.optional(z.array(z.unknown())),
    temperature: z.optional(z.boolean()),
    limit: z.optional(z.looseObject({ output: z.optional(z.number()) })),
    modalities: z.optional(z.looseObject({ input: z.optional(z.array(z.string())), output: z.optional(z.array(z.string())) })),
    status: z.optional(z.string()),
})

const providerSchema = z.looseObject({ models: z.record(z.string(), z.unknown()) })

type ModelsDevModel = z.infer<typeof modelSchema>
type ReasoningOption = z.infer<typeof reasoningOptionSchema>

export interface MapModelsDevOptions {
    /** ISO timestamp of the download; becomes `publishedAt`, and its date part becomes `catalogVersion`. */
    fetchedAt: string
    etag?: string | undefined
}

export type MapModelsDevResult =
    | { ok: true; snapshot: RemoteCatalogSnapshot; kept: number; skipped: number }
    | { ok: false; issues: string[] }

/** Thinking styles whose vendors reject a sampling temperature while reasoning is on. */
const CONSTRAINED_THINKING_STYLES: ReadonlySet<string> = new Set(['qwen.enable-thinking', 'openai.reasoning-effort', 'openai-responses.reasoning-effort'])

export function mapModelsDevCatalog(input: unknown, options: MapModelsDevOptions): MapModelsDevResult {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return { ok: false, issues: ['<root>: expected an object keyed by provider'] }
    }
    const providers = input as Record<string, unknown>
    const entries: ModelCapabilitiesV1[] = []
    let skipped = 0

    for (const protocol of Object.keys(FIRST_PARTY_PROVIDERS) as ProviderProtocol[]) {
        const seen = new Set<string>()
        for (const providerKey of FIRST_PARTY_PROVIDERS[protocol]) {
            const provider = providerSchema.safeParse(providers[providerKey])
            if (!provider.success) continue
            // Sort ids so the output does not depend on the JSON key order of the download.
            for (const rawId of Object.keys(provider.data.models).sort()) {
                const model = modelSchema.safeParse(provider.data.models[rawId])
                if (!model.success) {
                    skipped += 1
                    continue
                }
                const key = normalizeModelId(model.data.id)
                if (seen.has(key)) {
                    skipped += 1
                    continue
                }
                const entry = mapModel(protocol, providerKey, model.data)
                if (!entry) {
                    skipped += 1
                    continue
                }
                seen.add(key)
                entries.push(entry)
            }
        }
    }

    if (entries.length === 0) {
        return { ok: false, issues: ['catalog: no usable model entries'] }
    }
    const snapshot = remoteCatalogSnapshotSchema.safeParse({
        source: 'models.dev',
        catalog: {
            schemaVersion: 1,
            catalogVersion: options.fetchedAt.slice(0, 10),
            publishedAt: options.fetchedAt,
            entries,
        },
        fetchedAt: options.fetchedAt,
        ...(options.etag === undefined ? {} : { etag: options.etag }),
    })
    if (!snapshot.success) {
        return { ok: false, issues: snapshot.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`) }
    }
    return { ok: true, snapshot: snapshot.data, kept: entries.length, skipped }
}

function mapModel(protocol: ProviderProtocol, providerKey: string, model: ModelsDevModel): ModelCapabilitiesV1 | undefined {
    const id = model.id.trim()
    if (id.includes('*') || !MODEL_PATTERN_REGEX.test(id)) return undefined
    if (MODEL_ID_BLACKLIST.test(id)) return undefined
    if (model.modalities?.output && !model.modalities.output.includes('text')) return undefined
    const output = model.limit?.output
    if (output === undefined || !Number.isInteger(output) || output < MIN_OUTPUT_TOKENS) return undefined
    if (providerKey === 'openai' && protocol === 'openai-chat' && OPENAI_RESPONSES_ONLY.test(id)) return undefined
    if (providerKey === 'xai' && GROK_MULTI_AGENT.test(id)) return undefined
    if ((providerKey === 'alibaba-cn' || providerKey === 'alibaba') && !DASHSCOPE_ID_ALLOW.test(id)) return undefined

    const options = readReasoningOptions(model)
    const reasoning = model.reasoning === true ? mapReasoning(protocol, providerKey, id, options, output) : NO_REASONING
    const temperatureSupported = model.temperature === true && !(protocol === 'gemini-generate-content' && reasoning.parameterStyle === 'gemini.thinking-level')
    const temperature: ModelCapabilitiesV1['temperature'] = temperatureSupported
        ? { supported: true, min: 0, max: protocol === 'anthropic-messages' ? 1 : 2, defaultValue: 1 }
        : { supported: false }
    const hasThinkingControl = reasoning.parameterStyle !== 'none'
    // Grok shares OpenAI's effort styles but keeps accepting a temperature while it thinks.
    const constrainTemperature = temperatureSupported && hasThinkingControl && providerKey !== 'xai' && (protocol === 'anthropic-messages' || CONSTRAINED_THINKING_STYLES.has(reasoning.parameterStyle))

    return {
        schemaVersion: 1,
        modelPattern: id,
        protocol,
        reasoning: reasoning.reasoning,
        temperature,
        maxOutputTokens: { min: 1, max: output },
        ...(constrainTemperature ? { constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }] } : {}),
        parameterStyle: reasoning.parameterStyle,
        ...(model.modalities?.input ? { imageInput: model.modalities.input.includes('image') } : {}),
    }
}

interface ReadOptions {
    effort?: string[] | undefined
    toggle: boolean
    budget?: { min?: number | undefined; max?: number | undefined } | undefined
}

function readReasoningOptions(model: ModelsDevModel): ReadOptions {
    const read: ReadOptions = { toggle: false }
    for (const raw of model.reasoning_options ?? []) {
        const parsed = reasoningOptionSchema.safeParse(raw)
        if (!parsed.success) continue
        const option: ReasoningOption = parsed.data
        if (option.type === 'effort' && option.values.length > 0 && !read.effort) read.effort = [...option.values]
        else if (option.type === 'toggle') read.toggle = true
        else if (option.type === 'budget_tokens' && !read.budget) read.budget = { min: option.min, max: option.max }
    }
    return read
}

type MappedReasoning = Pick<ModelCapabilitiesV1, 'reasoning' | 'parameterStyle'>

const NO_REASONING: MappedReasoning = { reasoning: { kind: 'unsupported' }, parameterStyle: 'none' }
/** Always-on reasoning with no wire control (e.g. `deepseek-reasoner`). */
const ALWAYS_ON: MappedReasoning = { reasoning: { kind: 'toggle', canDisable: false }, parameterStyle: 'none' }

/** Grok thinks at `high` unless told otherwise; only grok-4.3 starts at `low`. */
const grokDefault = (id: string): string => normalizeModelId(id) === 'grok-4.3' ? 'low' : 'high'

function mapReasoning(protocol: ProviderProtocol, providerKey: string, id: string, options: ReadOptions, output: number): MappedReasoning {
    switch (protocol) {
        case 'anthropic-messages':
            if (options.effort) {
                return { reasoning: { kind: 'effort', values: options.effort, defaultValue: 'high', canDisable: options.toggle }, parameterStyle: 'anthropic.adaptive-effort' }
            }
            if (options.budget) {
                return { reasoning: budgetRange(options.budget.min ?? ANTHROPIC_BUDGET_MIN, Math.min(ANTHROPIC_BUDGET_CAP, output - 1), true), parameterStyle: 'anthropic.thinking-budget' }
            }
            return ALWAYS_ON
        case 'gemini-generate-content':
            if (options.effort) {
                return { reasoning: { kind: 'effort', values: options.effort, canDisable: false }, parameterStyle: 'gemini.thinking-level' }
            }
            if (options.budget) {
                const min = options.budget.min ?? 0
                return { reasoning: budgetRange(min, options.budget.max ?? DEFAULT_BUDGET_MAX, options.toggle || min === 0), parameterStyle: 'gemini.thinking-budget' }
            }
            return ALWAYS_ON
        case 'openai-chat':
            return mapOpenAIChatReasoning(providerKey, id, options)
        case 'openai-responses':
            // The same ladders as Chat Completions, Responses spelling.
            if (options.effort) return effortLadder(options.effort, providerKey === 'xai' ? grokDefault(id) : 'medium', 'openai-responses.reasoning-effort')
            return ALWAYS_ON
    }
}

function mapOpenAIChatReasoning(providerKey: string, id: string, options: ReadOptions): MappedReasoning {
    switch (providerKey) {
        case 'openai':
            if (options.effort) return effortLadder(options.effort, 'medium', 'openai.reasoning-effort')
            return ALWAYS_ON
        case 'xai':
            if (options.effort) return effortLadder(options.effort, grokDefault(id), 'openai.reasoning-effort')
            return ALWAYS_ON
        case 'alibaba-cn':
        case 'alibaba':
            if (options.budget) {
                return {
                    reasoning: budgetRange(options.budget.min ?? QWEN_BUDGET_MIN, options.budget.max ?? DEFAULT_BUDGET_MAX, options.toggle),
                    parameterStyle: 'qwen.enable-thinking',
                }
            }
            if (options.toggle) return { reasoning: { kind: 'toggle', canDisable: true }, parameterStyle: 'qwen.enable-thinking' }
            return ALWAYS_ON
        case 'deepseek':
            if (options.toggle && options.effort) {
                return { reasoning: { kind: 'effort', values: options.effort, defaultValue: pickDefault(options.effort, 'high'), canDisable: true }, parameterStyle: 'deepseek.thinking-effort' }
            }
            return mapCompatReasoning(options)
        default:
            // moonshotai, zhipuai, zai and any future `thinking.type` endpoint.
            return mapCompatReasoning(options)
    }
}

function mapCompatReasoning(options: ReadOptions): MappedReasoning {
    if (options.toggle) return { reasoning: { kind: 'toggle', canDisable: true }, parameterStyle: 'compat.thinking-type' }
    if (options.effort) return effortLadder(options.effort, 'high', 'openai.reasoning-effort')
    return ALWAYS_ON
}

function effortLadder(values: string[], preferred: string, parameterStyle: 'openai.reasoning-effort' | 'openai-responses.reasoning-effort'): MappedReasoning {
    return { reasoning: { kind: 'effort', values, defaultValue: pickDefault(values, preferred), canDisable: values.includes('none') }, parameterStyle }
}

function pickDefault(values: string[], preferred: string): string {
    return values.includes(preferred) ? preferred : values[0] ?? preferred
}

function budgetRange(minTokens: number, maxTokens: number, canDisable: boolean): ModelCapabilitiesV1['reasoning'] {
    const max = Math.max(1, maxTokens)
    return { kind: 'budget', minTokens: Math.min(minTokens, max), maxTokens: max, canDisable }
}
