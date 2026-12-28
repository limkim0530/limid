import * as z from 'zod/mini'

/**
 * The user's agreement to where their text, pictures and keys go. It lives in `storage.local` under its own key and
 * stays on this device: it is not part of the settings, a backup or the sync. Only the worker writes it. A new
 * `version` asks everyone again.
 */
export const CONSENT_STORAGE_KEY = 'consent' as const

export const storedConsentSchema = z.object({ version: z.literal(1), acceptedAt: z.int().check(z.nonnegative()) })
export type StoredConsent = z.infer<typeof storedConsentSchema>

export const consentRequestSchema = z.discriminatedUnion('type', [
    z.strictObject({ version: z.literal(1), type: z.literal('consent.get') }),
    z.strictObject({ version: z.literal(1), type: z.literal('consent.set'), payload: z.strictObject({ accepted: z.boolean() }) }),
])
export type ConsentRequest = z.infer<typeof consentRequestSchema>

/** A request that fails gets the worker's general error reply, which does not match this. */
export const consentResponseSchema = z.strictObject({ version: z.literal(1), type: z.literal('consent.state'), payload: z.strictObject({ accepted: z.boolean() }) })
export type ConsentResponse = z.infer<typeof consentResponseSchema>
