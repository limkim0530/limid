import type { ProviderDialectId, ProviderProtocol, ProviderSettings } from '@limid/contracts'
import { getDialectPreset, sameAddress } from '@limid/provider-clients/shared'

/**
 * Services offered in the connection card. A preset only knows how to reach a
 * service, never which models it has. Nothing here is stored: the picker reads
 * the service back from the connection itself.
 */
export type VendorId = 'openai' | 'azure' | 'anthropic' | 'gemini' | 'grok' | 'openrouter' | 'deepseek' | 'bailian' | 'glm-cn' | 'glm-global' | 'kimi-cn' | 'kimi-global' | 'minimax-cn' | 'minimax-global'
export type VendorChoice = VendorId | 'custom'

interface VendorConnection {
    protocol: ProviderProtocol
    dialect: ProviderDialectId
    baseUrl: string
}
export interface VendorPreset {
    id: VendorId
    /** The first one is what a choice writes; the others are only recognized, unless `keepsProtocol` is set. */
    connections: readonly [VendorConnection, ...VendorConnection[]]
    /** Both protocols are current, so a choice stays on the one in use. */
    keepsProtocol?: boolean
    /** Every customer has their own address, so any address counts as this service. */
    ownAddress?: boolean
    /** The protocol's example model is one of this service's own. */
    exampleModel?: boolean
}

const official = (protocol: ProviderProtocol, dialect: ProviderDialectId = 'standard'): VendorConnection =>
    ({ protocol, dialect, baseUrl: getDialectPreset(protocol, dialect).defaultBaseUrl })
const compatible = (protocol: ProviderProtocol, baseUrl: string): VendorConnection => ({ protocol, dialect: 'custom', baseUrl })

/** Addresses checked against each vendor's documentation on 2026-12-26. */
export const VENDOR_PRESETS: readonly VendorPreset[] = [
    { id: 'openai', connections: [official('openai-chat'), official('openai-responses')], keepsProtocol: true, exampleModel: true },
    { id: 'azure', connections: [official('openai-chat', 'azure'), official('openai-responses', 'azure')], keepsProtocol: true, ownAddress: true, exampleModel: true },
    { id: 'anthropic', connections: [official('anthropic-messages')], exampleModel: true },
    { id: 'gemini', connections: [official('gemini-generate-content')], exampleModel: true },
    // xAI deprecated Chat Completions in favour of Responses.
    { id: 'grok', connections: [compatible('openai-responses', 'https://api.grok.com/v1'), compatible('openai-chat', 'https://api.grok.com/v1')] },
    { id: 'openrouter', connections: [compatible('openai-chat', 'https://openrouter.ai/api/v1'), compatible('openai-responses', 'https://openrouter.ai/api/v1')], keepsProtocol: true },
    { id: 'deepseek', connections: [compatible('openai-chat', 'https://api.deepseek.com')] },
    { id: 'bailian', connections: [compatible('openai-chat', 'https://dashscope.aliyuncs.com/compatible-mode/v1')] },
    { id: 'glm-cn', connections: [compatible('openai-chat', 'https://open.bigmodel.cn/api/paas/v4')] },
    { id: 'glm-global', connections: [compatible('openai-chat', 'https://api.z.ai/api/paas/v4')] },
    { id: 'kimi-cn', connections: [compatible('openai-chat', 'https://api.moonshot.cn/v1')] },
    { id: 'kimi-global', connections: [compatible('openai-chat', 'https://api.moonshot.ai/v1')] },
    { id: 'minimax-cn', connections: [compatible('openai-chat', 'https://api.minimax.cn/v1')] },
    { id: 'minimax-global', connections: [compatible('openai-chat', 'https://api.minimax.io/v1')] },
]

export function matchVendor(connection: VendorConnection): VendorPreset | undefined {
    return VENDOR_PRESETS.find(vendor => vendor.connections.some(item => item.protocol === connection.protocol && item.dialect === connection.dialect
        && (vendor.ownAddress === true || sameAddress(item.baseUrl, connection.baseUrl))))
}

export interface VendorNaming {
    /** The name the choice brings along. */
    name: string
    /** Names the page filled in itself; any other name is the user's and stays. */
    replaceable: ReadonlySet<string>
}

/** Rewrites the connection only: the API key and the models are left as they are. */
export function applyVendor(provider: ProviderSettings, choice: VendorChoice, naming: VendorNaming): ProviderSettings {
    if ((matchVendor(provider)?.id ?? 'custom') === choice) return provider
    const typed = provider.name.trim()
    const name = typed === '' || naming.replaceable.has(typed) ? naming.name : provider.name
    const preset = VENDOR_PRESETS.find(item => item.id === choice)
    if (!preset) return { ...provider, name, dialect: 'custom', baseUrl: '' }
    const connection = (preset.keepsProtocol ? preset.connections.find(item => item.protocol === provider.protocol) : undefined) ?? preset.connections[0]
    return { ...provider, name, ...connection }
}
