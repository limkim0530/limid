import { PROTOCOL_DIALECTS, type ProviderProtocol, type ProviderSettings } from '@limid/contracts'
import { normalizeBaseUrl, PROTOCOL_ORDER } from '@limid/provider-clients/shared'
import { describe, expect, it } from 'vitest'
import { optionsMessages } from '../../i18n/messages/options'
import { applyVendor, matchVendor, VENDOR_PRESETS } from './vendor-presets'

const provider = (patch: Partial<ProviderSettings> = {}): ProviderSettings => ({
    id: 'p', name: 'New provider', protocol: 'openai-chat', dialect: 'custom', baseUrl: 'https://gateway.test/v1', apiKey: 'sk-kept', defaultModelId: 'm',
    models: [{ id: 'm', generationPreferences: { reasoning: { mode: 'provider-default' } } }], ...patch,
})
const naming = (name: string) => ({ name, replaceable: new Set(['New provider', '新提供方', 'DeepSeek', 'Kimi 国内版']) })

describe('service presets', () => {
    it.each(VENDOR_PRESETS.map(vendor => vendor.id))('%s fills in the connection only and is read back from it', id => {
        const before = provider()
        const after = applyVendor(before, id, naming('Preset'))
        expect(matchVendor(after)?.id).toBe(id)
        expect(after).toEqual({ ...before, name: 'Preset', protocol: after.protocol, dialect: after.dialect, baseUrl: after.baseUrl })
        expect(PROTOCOL_DIALECTS[after.protocol]).toContain(after.dialect)
        if (id === 'azure') expect(after.baseUrl).toBe('')
        else expect(normalizeBaseUrl(after.baseUrl).url.protocol).toBe('https:')
    })
    it('reads every listed connection back as its own service', () => {
        for (const vendor of VENDOR_PRESETS) for (const connection of vendor.connections) expect(matchVendor(connection)?.id).toBe(vendor.id)
    })
    it('needs protocol, endpoint and address to agree; only a trailing slash is forgiven', () => {
        const glm = applyVendor(provider(), 'glm-cn', naming('GLM'))
        expect(matchVendor({ ...glm, baseUrl: glm.baseUrl + '/' })?.id).toBe('glm-cn')
        expect(matchVendor({ ...glm, baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4' })).toBeUndefined()
        expect(matchVendor({ ...glm, protocol: 'openai-responses' })).toBeUndefined()
        expect(matchVendor({ ...glm, dialect: 'standard' })).toBeUndefined()
        expect(matchVendor({ ...glm, dialect: 'azure' })?.id).toBe('azure')
        expect(matchVendor({ ...glm, baseUrl: '' })).toBeUndefined()
    })
    it('lists the services in the order the user asked for', () => {
        expect(VENDOR_PRESETS.map(vendor => vendor.id)).toEqual(['openai', 'azure', 'anthropic', 'gemini', 'grok', 'openrouter', 'deepseek', 'bailian', 'glm-cn', 'glm-global', 'kimi-cn', 'kimi-global', 'minimax-cn', 'minimax-global'])
    })
    it('stays on the protocol in use for OpenAI, Azure and OpenRouter, but moves Grok off its deprecated one', () => {
        const responses = provider({ protocol: 'openai-responses' })
        expect(applyVendor(responses, 'openai', naming('x')).protocol).toBe('openai-responses')
        expect(applyVendor(responses, 'azure', naming('x')).protocol).toBe('openai-responses')
        expect(applyVendor(responses, 'openrouter', naming('x'))).toMatchObject({ protocol: 'openai-responses', baseUrl: 'https://openrouter.ai/api/v1' })
        expect(applyVendor(provider(), 'openrouter', naming('x')).protocol).toBe('openai-chat')
        expect(applyVendor(provider({ protocol: 'anthropic-messages' }), 'openai', naming('x')).protocol).toBe('openai-chat')
        expect(applyVendor(provider(), 'grok', naming('x')).protocol).toBe('openai-responses')
        // A Grok provider already on Chat is recognized, so choosing it again changes nothing.
        const chat = provider({ baseUrl: 'https://api.grok.com/v1' })
        expect(applyVendor(chat, 'grok', naming('x'))).toBe(chat)
    })
    it('replaces only names the page gave', () => {
        for (const name of ['', '  ', 'New provider', '新提供方', 'DeepSeek', 'Kimi 国内版']) expect(applyVendor(provider({ name }), 'grok', naming('Grok')).name).toBe('Grok')
        for (const name of ['My gateway', 'DeepSeek work']) expect(applyVendor(provider({ name }), 'grok', naming('Grok')).name).toBe(name)
    })
    it('Custom keeps the protocol and leaves the address to the user', () => {
        const claude = provider({ name: 'DeepSeek', protocol: 'anthropic-messages', dialect: 'standard', baseUrl: 'https://api.anthropic.com' })
        expect(applyVendor(claude, 'custom', naming('New provider'))).toEqual({ ...claude, name: 'New provider', dialect: 'custom', baseUrl: '' })
        const own = provider({ dialect: 'standard' })
        expect(applyVendor(own, 'custom', naming('New provider'))).toBe(own)
    })
    it('explains every service, protocol and endpoint in both languages', () => {
        const keys = [
            ...[...VENDOR_PRESETS.map(vendor => vendor.id), 'custom'].flatMap(id => [`vendor.${id}`, `keyHint.${id}`]),
            ...PROTOCOL_ORDER.flatMap((protocol: ProviderProtocol) => [`protocolHint.${protocol}`, ...PROTOCOL_DIALECTS[protocol].map(dialect => `dialectHint.${protocol}.${dialect}`)]),
        ]
        for (const messages of Object.values(optionsMessages)) for (const key of keys) expect((messages as Record<string, unknown>)[key], key).toEqual(expect.stringMatching(/\S/))
    })
})
