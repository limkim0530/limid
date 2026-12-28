import type { ModelCapabilitiesV1 } from '@limid/contracts'

/**
 * The capability profile schema and the parameter-style tables live in
 * `@limid/contracts` so the settings schema can validate per-model overrides.
 * They are re-exported here for the existing importers; this module keeps only
 * the resolution result types.
 */
export {
    capabilityConstraintSchema,
    isParameterStyleAllowed,
    MODEL_PATTERN_REGEX,
    modelCapabilitiesV1Schema,
    modelCapabilityOverrideSchema,
    PARAMETER_STYLE_KINDS,
    PARAMETER_STYLES,
    PROTOCOL_PARAMETER_STYLES,
    reasoningCapabilitySchema,
    temperatureCapabilitySchema,
} from '@limid/contracts'
export type {
    CapabilityConstraint,
    ModelCapabilitiesV1,
    ModelCapabilityOverride,
    ParameterStyle,
    ReasoningCapability,
    ReasoningKind,
    TemperatureCapability,
} from '@limid/contracts'

/** Where a resolved profile came from. `builtin` is a correction or the packaged catalog, whose version is missing when it could not be read. */
export type CapabilitySource =
    | { kind: 'unknown-model' }
    | { kind: 'builtin'; catalogVersion: string | undefined }
    | { kind: 'remote'; catalogVersion: string; fetchedAt: string }
    | { kind: 'user-override' }

export interface ResolvedCapabilities {
    capabilities: ModelCapabilitiesV1
    source: CapabilitySource
    /** True when no catalog matched and the conservative profile is in effect. */
    isUnknownModel: boolean
}
