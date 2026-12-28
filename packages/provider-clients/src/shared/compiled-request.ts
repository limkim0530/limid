import type { GenerationPreferences } from '@limid/contracts'
import type { PreferenceWarning } from '@limid/model-capabilities'
import type { JsonObject } from '../fetch-like'

/**
 * Output of every protocol's Request Compiler.
 *
 * - `body`: the exact JSON that will be sent;
 * - `warnings`: preferences that were reset or omitted, for the UI;
 * - `effectivePreferences`: what actually took effect, for echoing back.
 */
export interface CompiledRequest {
    body: JsonObject
    warnings: PreferenceWarning[]
    effectivePreferences: GenerationPreferences
}
