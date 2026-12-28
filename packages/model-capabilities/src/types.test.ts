import { PROVIDER_PROTOCOLS } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { parseRemoteCatalog } from './remote-catalog'
import { modelCapabilitiesV1Schema, PARAMETER_STYLE_KINDS, PARAMETER_STYLES, PROTOCOL_PARAMETER_STYLES, type ModelCapabilitiesV1 } from './types'

const base: ModelCapabilitiesV1 = {
    schemaVersion: 1,
    modelPattern: 'x*',
    protocol: 'anthropic-messages',
    reasoning: { kind: 'unsupported' },
    temperature: { supported: false },
    parameterStyle: 'none',
}

describe('parameter style table', () => {
    it('covers every style and only accepts the listed reasoning kinds', () => {
        for (const style of PARAMETER_STYLES) {
            expect(PARAMETER_STYLE_KINDS[style].length, style).toBeGreaterThan(0)
        }
        const effort: ModelCapabilitiesV1['reasoning'] = { kind: 'effort', values: ['low', 'high'], canDisable: false }
        const budget: ModelCapabilitiesV1['reasoning'] = { kind: 'budget', minTokens: 1, maxTokens: 10, canDisable: true }
        const toggle: ModelCapabilitiesV1['reasoning'] = { kind: 'toggle', canDisable: false }
        // Each style is tried on the protocol that implements it.
        const protocolOf = (style: ModelCapabilitiesV1['parameterStyle']): ModelCapabilitiesV1['protocol'] => PROVIDER_PROTOCOLS.find((protocol) => PROTOCOL_PARAMETER_STYLES[protocol].includes(style)) ?? 'openai-chat'
        const accepts = (reasoning: ModelCapabilitiesV1['reasoning'], parameterStyle: ModelCapabilitiesV1['parameterStyle']): boolean =>
            modelCapabilitiesV1Schema.safeParse({ ...base, protocol: protocolOf(parameterStyle), reasoning, parameterStyle }).success

        expect(accepts(effort, 'anthropic.adaptive-effort')).toBe(true)
        expect(accepts(effort, 'gemini.thinking-level')).toBe(true)
        expect(accepts(budget, 'anthropic.thinking-budget')).toBe(true)
        expect(accepts(budget, 'gemini.thinking-budget')).toBe(true)
        expect(accepts(toggle, 'none')).toBe(true)
        expect(accepts(toggle, 'compat.thinking-type')).toBe(true)
        expect(accepts(effort, 'deepseek.thinking-effort')).toBe(true)
        expect(accepts(effort, 'openai-responses.reasoning-effort')).toBe(true)

        expect(accepts(effort, 'anthropic.thinking-budget')).toBe(false)
        expect(accepts(effort, 'compat.thinking-type')).toBe(false)
        expect(accepts(toggle, 'deepseek.thinking-effort')).toBe(false)
        expect(accepts(budget, 'deepseek.thinking-effort')).toBe(false)
        expect(accepts(toggle, 'openai-responses.reasoning-effort')).toBe(false)
        expect(accepts(budget, 'openai-responses.reasoning-effort')).toBe(false)
        expect(accepts(effort, 'gemini.thinking-budget')).toBe(false)
        expect(accepts(budget, 'anthropic.adaptive-effort')).toBe(false)
        expect(accepts(budget, 'gemini.thinking-level')).toBe(false)
        expect(accepts(toggle, 'anthropic.adaptive-effort')).toBe(false)
        expect(accepts(effort, 'none')).toBe(false)
    })

    it('unsupported reasoning is valid with any style because nothing is emitted', () => {
        for (const parameterStyle of PARAMETER_STYLES) {
            const protocol = PROVIDER_PROTOCOLS.find((candidate) => PROTOCOL_PARAMETER_STYLES[candidate].includes(parameterStyle))
            expect(modelCapabilitiesV1Schema.safeParse({ ...base, protocol, parameterStyle }).success, parameterStyle).toBe(true)
        }
    })

    it('a style only fits the protocol that implements it', () => {
        for (const protocol of PROVIDER_PROTOCOLS) expect(PROTOCOL_PARAMETER_STYLES[protocol]).toContain('none')
        const crossed = modelCapabilitiesV1Schema.safeParse({ ...base, protocol: 'openai-chat', reasoning: { kind: 'effort', values: ['low'], canDisable: false }, parameterStyle: 'anthropic.adaptive-effort' })
        expect(crossed.success).toBe(false)
        expect((crossed.error?.issues[0] as { params?: { reason?: string } } | undefined)?.params?.reason).toBe('capability-style-protocol')
    })

    it('remote catalogs may use the new styles but nothing else', () => {
        const catalog = { schemaVersion: 1, catalogVersion: 'r2', publishedAt: '2026-09-09T00:00:00Z', entries: [{ ...base, reasoning: { kind: 'effort', values: ['low'], canDisable: false }, parameterStyle: 'anthropic.adaptive-effort' }] }
        expect(parseRemoteCatalog(catalog).ok).toBe(true)
        expect(parseRemoteCatalog({ ...catalog, entries: [{ ...catalog.entries[0], parameterStyle: 'anthropic.magic' }] }).ok).toBe(false)
        expect(parseRemoteCatalog({ ...catalog, entries: [{ ...catalog.entries[0], protocol: 'vertex' }] }).ok).toBe(false)
    })
})
