import * as z from 'zod/mini'
import { ENCRYPTED_KEYS_ALGORITHM } from './backup-limits'

/** Apart from the other blocks of a backup, because the worker needs only these for the sync. */
const base64 = (maxLength: number) => z.string().check(z.maxLength(maxLength), z.regex(/^[A-Za-z0-9+/]+={0,2}$/))

/** The API keys of a backup, encrypted with the user's passphrase. */
export const encryptedKeysSchema = z.object({
    algorithm: z.literal(ENCRYPTED_KEYS_ALGORITHM),
    /** Bounded so an odd file cannot keep the page busy. */
    iterations: z.int().check(z.minimum(100_000), z.maximum(5_000_000)),
    salt: base64(88),
    iv: base64(24),
    data: base64(3_000_000),
})

/** What `data` holds. A key belongs to its provider at this address only: a file whose address was changed must not send it elsewhere. */
export const backupKeysSchema = z.array(z.object({
    providerId: z.string().check(z.minLength(1), z.maxLength(64)),
    baseUrl: z.string().check(z.minLength(1), z.maxLength(2048)),
    apiKey: z.string().check(z.minLength(1), z.maxLength(4096)),
})).check(z.maxLength(50))

export type EncryptedKeys = z.infer<typeof encryptedKeysSchema>
export type BackupKey = z.infer<typeof backupKeysSchema>[number]
