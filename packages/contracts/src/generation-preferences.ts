import * as z from 'zod/mini'

/**
 * User intent about model generation. This is what gets persisted with an
 * action / provider; it never stores raw protocol fields such as
 * `reasoning_effort` or `thinking.budget_tokens`.
 *
 * Each `mode` keeps the real semantics of the underlying model family: an
 * effort ladder, a token budget or a toggle are not interchangeable and the
 * Request Compiler never converts one into another implicitly.
 */
export const reasoningSelectionSchema = z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('provider-default') }),
    z.object({ mode: z.literal('disabled') }),
    z.object({ mode: z.literal('effort'), value: z.string().check(z.minLength(1), z.maxLength(64)) }),
    z.object({ mode: z.literal('budget'), tokens: z.int().check(z.minimum(0), z.maximum(1_000_000)) }),
    z.object({ mode: z.literal('enabled') }),
])

export type ReasoningSelection = z.infer<typeof reasoningSelectionSchema>

export const generationPreferencesSchema = z.object({
    reasoning: reasoningSelectionSchema,
    temperature: z.optional(z.number().check(z.minimum(0), z.maximum(2))),
    maxOutputTokens: z.optional(z.int().check(z.minimum(1), z.maximum(4_000_000))),
})

export type GenerationPreferences = z.infer<typeof generationPreferencesSchema>

export const DEFAULT_GENERATION_PREFERENCES: GenerationPreferences = {
    reasoning: { mode: 'provider-default' },
}
