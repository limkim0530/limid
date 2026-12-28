import { modelCapabilitiesV1Schema, type ModelCapabilitiesV1 } from '@limid/model-capabilities'
import profiles from './profiles.json'

/** A real model's profile, frozen on 2026-12-27 so that updating the packaged catalog never changes these tests. */
export function profile(protocol: ModelCapabilitiesV1['protocol'], modelId: string): ModelCapabilitiesV1 {
    return modelCapabilitiesV1Schema.parse(profiles.find((entry) => entry.protocol === protocol && entry.modelPattern === modelId))
}
