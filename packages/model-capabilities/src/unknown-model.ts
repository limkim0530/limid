import type { ModelCapabilitiesV1, ProviderProtocol } from '@limid/contracts'

/**
 * Conservative profile applied when no catalog layer knows the model.
 *
 * Only the protocol's most basic streaming text request is allowed: no
 * reasoning fields, no sampling parameters, no output-token limits. The user
 * may create an explicit override to unlock more (see resolveCapabilities).
 */
export function unknownModelCapabilities(protocol: ProviderProtocol): ModelCapabilitiesV1 {
    return {
        schemaVersion: 1,
        modelPattern: '*',
        protocol,
        reasoning: { kind: 'unsupported' },
        temperature: { supported: false },
        parameterStyle: 'none',
    }
}
