import * as z from 'zod/mini'

/**
 * What did not work in this browser session. It lives in `storage.session`: only
 * the worker writes it, the settings page shows it, and nothing sends it
 * anywhere.
 */
export const DIAGNOSTICS_STORAGE_KEY = 'diagnostics' as const
export const MAX_DIAGNOSTICS = 200

export const diagnosticRecordSchema = z.object({
    at: z.number(),
    /** Event, error code, sub-code, HTTP status and the like, separated by spaces. */
    text: z.string(),
    /** How long it took, in milliseconds. */
    ms: z.optional(z.number()),
    /** The same thing several times in a row is one record. */
    count: z.optional(z.number()),
})
export type DiagnosticRecord = z.infer<typeof diagnosticRecordSchema>

/** An unexpected error in one of the interfaces: its kind and place, never its message. */
export const interfaceFailureSchema = z.strictObject({
    version: z.literal(1),
    type: z.literal('diagnostics.interface-failed'),
    payload: z.strictObject({ page: z.enum(['options', 'side-panel', 'area', 'card']), trace: z.string().check(z.maxLength(300)) }),
})
export type InterfaceFailure = z.infer<typeof interfaceFailureSchema>
