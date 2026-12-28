import type { ModelCapabilitiesV1 } from './types'

/**
 * Models the generated catalog lacks or gets wrong; they win over both catalogs. `pnpm sync-catalog` reports
 * when an entry is no longer needed. Checked against the Claude docs on 2026-12-27.
 */
export const CORRECTIONS: readonly ModelCapabilitiesV1[] = [
    // models.dev's api.json has no Mythos. Thinking is always on, as with Fable.
    ...['claude-mythos-5', 'claude-mythos-5-1', 'claude-mythos-5-2'].map((modelPattern): ModelCapabilitiesV1 => ({
        schemaVersion: 1,
        modelPattern,
        protocol: 'anthropic-messages',
        reasoning: { kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'], defaultValue: 'high', canDisable: false },
        temperature: { supported: false },
        maxOutputTokens: { min: 1, max: 128_000 },
        parameterStyle: 'anthropic.adaptive-effort',
        imageInput: true,
    })),
    // models.dev lists effort levels next to the budget; the model only thinks with a budget. Retires 2027-01-22.
    {
        schemaVersion: 1,
        modelPattern: 'claude-opus-4-5*',
        protocol: 'anthropic-messages',
        // 32,000 is a product cap.
        reasoning: { kind: 'budget', minTokens: 1_024, maxTokens: 32_000, canDisable: true },
        temperature: { supported: true, min: 0, max: 1, defaultValue: 1 },
        maxOutputTokens: { min: 1, max: 64_000 },
        constraints: [{ when: 'reasoning-enabled', disable: 'temperature' }],
        parameterStyle: 'anthropic.thinking-budget',
        imageInput: true,
    },
]
