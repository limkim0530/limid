import * as z from 'zod/mini'
import { PROVIDER_PROTOCOLS, type ProviderProtocol } from './settings'

/**
 * Model capability profile, schemaVersion 1. It lives here rather than in
 * `@limid/model-capabilities` so that the settings schema can validate per-model
 * overrides without a package cycle.
 *
 * A profile describes what a model *accepts*; it never describes how to spell
 * a parameter on the wire. Wire spelling is owned by the Request Compiler of
 * each protocol, keyed by the closed `parameterStyle` enum below. Remote or
 * user-provided data can therefore only select a compiler branch that already
 * exists in code; it can never introduce executable mapping logic.
 */

/**
 * Well-known parameter styles. Adding a value here requires a compiler branch
 * and golden fixtures in provider-clients.
 *
 * - `none`: no reasoning-related fields are ever emitted.
 * - `openai.reasoning-effort`: `reasoning_effort: <effort>` (OpenAI o-series, GPT-5 family).
 * - `qwen.enable-thinking`: `enable_thinking: boolean` plus optional
 *   `thinking_budget: number` (DashScope OpenAI-compatible mode for Qwen3).
 * - `compat.thinking-type`: `thinking: { type: 'enabled' | 'disabled' }` on Chat
 *   Completions (Kimi, GLM and other compatible endpoints).
 * - `deepseek.thinking-effort`: `thinking: { type: 'enabled' }` plus
 *   `reasoning_effort: <effort>`; `disabled` sends `thinking: { type: 'disabled' }` (DeepSeek V4).
 * - `openai-responses.reasoning-effort`: `reasoning: { effort: <effort> }` on the
 *   Responses API; the same effort value is spelled differently from
 *   `openai.reasoning-effort`, so it is a separate style.
 * - `anthropic.adaptive-effort`: `thinking: { type: 'adaptive' }` plus
 *   `output_config: { effort }`; `disabled` sends `thinking: { type: 'disabled' }`.
 * - `anthropic.thinking-budget`: `thinking: { type: 'enabled', budget_tokens }`
 *   (Claude 4.5 family); `disabled` omits `thinking`.
 * - `gemini.thinking-level`: `generationConfig.thinkingConfig.thinkingLevel` (Gemini 3.x).
 * - `gemini.thinking-budget`: `generationConfig.thinkingConfig.thinkingBudget`
 *   (Gemini 2.5); `disabled` sends `thinkingBudget: 0`.
 */
export const PARAMETER_STYLES = [
    'none',
    'openai.reasoning-effort',
    'qwen.enable-thinking',
    'compat.thinking-type',
    'deepseek.thinking-effort',
    'openai-responses.reasoning-effort',
    'anthropic.adaptive-effort',
    'anthropic.thinking-budget',
    'gemini.thinking-level',
    'gemini.thinking-budget',
] as const
export type ParameterStyle = (typeof PARAMETER_STYLES)[number]

/** Styles each protocol's compiler implements. `none` is valid everywhere. */
export const PROTOCOL_PARAMETER_STYLES: Record<ProviderProtocol, readonly ParameterStyle[]> = {
    'openai-chat': ['none', 'openai.reasoning-effort', 'qwen.enable-thinking', 'compat.thinking-type', 'deepseek.thinking-effort'],
    'openai-responses': ['none', 'openai-responses.reasoning-effort'],
    'anthropic-messages': ['none', 'anthropic.adaptive-effort', 'anthropic.thinking-budget'],
    'gemini-generate-content': ['none', 'gemini.thinking-level', 'gemini.thinking-budget'],
}

export function isParameterStyleAllowed(protocol: ProviderProtocol, style: ParameterStyle): boolean {
    return PROTOCOL_PARAMETER_STYLES[protocol].includes(style)
}

export const reasoningCapabilitySchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('unsupported') }),
    z.object({
        kind: z.literal('effort'),
        values: z.array(z.string().check(z.minLength(1), z.maxLength(64))).check(z.minLength(1), z.maxLength(16)),
        defaultValue: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
        canDisable: z.boolean(),
    }),
    z.object({
        kind: z.literal('budget'),
        minTokens: z.int().check(z.minimum(0)),
        maxTokens: z.int().check(z.minimum(1)),
        defaultTokens: z.optional(z.int().check(z.minimum(0))),
        canDisable: z.boolean(),
    }),
    z.object({
        kind: z.literal('toggle'),
        canDisable: z.boolean(),
    }),
])

export type ReasoningCapability = z.infer<typeof reasoningCapabilitySchema>
export type ReasoningKind = ReasoningCapability['kind']

/**
 * Reasoning kinds each parameter style can express. `unsupported` is valid
 * with every style (nothing is ever emitted); anything else must be listed
 * here or the profile is rejected. The compilers switch on the same table.
 */
export const PARAMETER_STYLE_KINDS: Record<ParameterStyle, readonly ReasoningKind[]> = {
    'none': ['unsupported', 'toggle'],
    'openai.reasoning-effort': ['effort'],
    'qwen.enable-thinking': ['budget', 'toggle'],
    'compat.thinking-type': ['toggle'],
    'deepseek.thinking-effort': ['effort'],
    'openai-responses.reasoning-effort': ['effort'],
    'anthropic.adaptive-effort': ['effort'],
    'anthropic.thinking-budget': ['budget'],
    'gemini.thinking-level': ['effort'],
    'gemini.thinking-budget': ['budget'],
}

export const temperatureCapabilitySchema = z.discriminatedUnion('supported', [
    z.object({ supported: z.literal(false) }),
    z.object({
        supported: z.literal(true),
        min: z.number().check(z.minimum(0)),
        max: z.number().check(z.maximum(2)),
        defaultValue: z.optional(z.number()),
    }),
])

export type TemperatureCapability = z.infer<typeof temperatureCapabilitySchema>

export const capabilityConstraintSchema = z.object({
    when: z.literal('reasoning-enabled'),
    disable: z.enum(['temperature', 'topP']),
})

export type CapabilityConstraint = z.infer<typeof capabilityConstraintSchema>

/**
 * `modelPattern` is a case-insensitive glob where `*` matches any run of
 * characters. Exact patterns win over wildcard patterns; among wildcard
 * patterns the one with the longest literal prefix wins.
 */
export const MODEL_PATTERN_REGEX = /^[a-z0-9][a-z0-9._:/-]*\*?$|^\*$/i

/** The profile body shared by catalog entries and per-model overrides. */
const capabilityShapeSchema = z.object({
    reasoning: reasoningCapabilitySchema,
    temperature: temperatureCapabilitySchema,
    maxOutputTokens: z.optional(z.object({
        min: z.int().check(z.minimum(1)),
        max: z.int().check(z.minimum(1)),
    })),
    constraints: z.optional(z.array(capabilityConstraintSchema).check(z.maxLength(8))),
    parameterStyle: z.enum(PARAMETER_STYLES),
})

type CapabilityShape = z.infer<typeof capabilityShapeSchema>

/**
 * Range and style/kind rules shared by `modelCapabilitiesV1Schema` and
 * `modelCapabilityOverrideSchema`. Each issue carries a stable `params.reason`
 * the Options page maps to copy.
 */
function refineCapabilityShape(value: CapabilityShape, ctx: z.core.$RefinementCtx): void {
    // Zod 4 runs refinements even when a field check failed; the shape may then be partial.
    if (!value.reasoning || !value.temperature || !value.parameterStyle) return
    if (value.reasoning.kind === 'budget' && value.reasoning.minTokens > value.reasoning.maxTokens) {
        ctx.addIssue({ code: 'custom', path: ['reasoning'], message: 'minTokens must be <= maxTokens', params: { reason: 'capability-range-inverted' } })
    }
    if (value.temperature.supported && value.temperature.min > value.temperature.max) {
        ctx.addIssue({ code: 'custom', path: ['temperature'], message: 'min must be <= max', params: { reason: 'capability-range-inverted' } })
    }
    if (value.maxOutputTokens && value.maxOutputTokens.min > value.maxOutputTokens.max) {
        ctx.addIssue({ code: 'custom', path: ['maxOutputTokens'], message: 'min must be <= max', params: { reason: 'capability-range-inverted' } })
    }
    const kind = value.reasoning.kind
    if (kind !== 'unsupported' && !PARAMETER_STYLE_KINDS[value.parameterStyle].includes(kind)) {
        ctx.addIssue({
            code: 'custom',
            path: ['parameterStyle'],
            message: `${kind} reasoning cannot be expressed by parameter style ${value.parameterStyle}`,
            params: { reason: 'capability-style-kind' },
        })
    }
}

export const modelCapabilitiesV1Schema = z
    .extend(capabilityShapeSchema, {
        schemaVersion: z.literal(1),
        modelPattern: z.string().check(z.minLength(1), z.maxLength(200), z.regex(MODEL_PATTERN_REGEX, 'Invalid model pattern')),
        protocol: z.enum(PROVIDER_PROTOCOLS),
        /** Accepts pictures as input; absent means the catalog does not say. Only shown as a hint, never sent. */
        imageInput: z.optional(z.boolean()),
    })
    .check(z.superRefine((value, ctx) => {
        refineCapabilityShape(value, ctx)
        if (!isParameterStyleAllowed(value.protocol, value.parameterStyle)) {
            ctx.addIssue({
                code: 'custom',
                path: ['parameterStyle'],
                message: `Parameter style ${value.parameterStyle} is not implemented for protocol ${value.protocol}`,
                params: { reason: 'capability-style-protocol' },
            })
        }
    }))

export type ModelCapabilitiesV1 = z.infer<typeof modelCapabilitiesV1Schema>

/**
 * A full profile minus the catalog-only fields, attached to one configured
 * model. Whether the style fits the provider's protocol is checked by the
 * provider schema, which knows the protocol.
 */
export const modelCapabilityOverrideSchema = capabilityShapeSchema.check(z.superRefine(refineCapabilityShape))

export type ModelCapabilityOverride = z.infer<typeof modelCapabilityOverrideSchema>

/**
 * Remote capability catalog: versioned JSON data, strictly validated. Anything not expressible by
 * `modelCapabilitiesV1Schema` — in particular an unknown `parameterStyle` or any function-like
 * field — is rejected wholesale. Lives here rather than in model-capabilities so the management
 * messages can carry it.
 */
export const remoteCapabilityCatalogV1Schema = z.strictObject({
    schemaVersion: z.literal(1),
    catalogVersion: z.string().check(z.minLength(1), z.maxLength(64)),
    publishedAt: z.iso.datetime(),
    entries: z.array(modelCapabilitiesV1Schema).check(z.maxLength(2_000)),
})

export type RemoteCapabilityCatalogV1 = z.infer<typeof remoteCapabilityCatalogV1Schema>

/** `storage.local` key for the cached remote catalog; only the worker writes it. */
export const CAPABILITY_CATALOG_STORAGE_KEY = 'capabilityCatalog' as const

export const remoteCatalogSnapshotSchema = z.strictObject({
    source: z.literal('models.dev'),
    catalog: remoteCapabilityCatalogV1Schema,
    fetchedAt: z.iso.datetime(),
    etag: z.optional(z.string().check(z.maxLength(256))),
})

export type RemoteCatalogSnapshot = z.infer<typeof remoteCatalogSnapshotSchema>
