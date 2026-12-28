import { ENCRYPTED_KEYS_ALGORITHM } from '@limid/contracts/backup-limits'
import type { BackupKey, EncryptedKeys } from '@limid/contracts/backup-keys'

/** Encrypts API keys with a passphrase, for a backup and for the sync. */
const ITERATIONS = 600_000

/** Derived from a passphrase, which it does not reveal; the browser never gives the key itself away. */
export interface PassphraseKey { key: CryptoKey; salt: string; iterations: number }

function toBase64(bytes: Uint8Array): string {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
}
const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (character) => character.charCodeAt(0))
const random = (length: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(length))

/** The key for this envelope, or one for new envelopes. */
export async function derivePassphraseKey(passphrase: string, { salt, iterations }: Pick<EncryptedKeys, 'salt' | 'iterations'> = { salt: toBase64(random(16)), iterations: ITERATIONS }): Promise<PassphraseKey> {
    // The same characters can be typed as different code points on another system.
    const secret = new TextEncoder().encode(passphrase.normalize('NFKC'))
    const material = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveKey'])
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(salt), iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    return { key, salt, iterations }
}

export async function sealKeys(keys: readonly BackupKey[], { key, salt, iterations }: PassphraseKey): Promise<EncryptedKeys> {
    const iv = random(12)
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(keys)))
    return { algorithm: ENCRYPTED_KEYS_ALGORITHM, iterations, salt, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) }
}

/** Undefined for another passphrase and for damaged data: the cipher cannot tell the two apart. `read` checks the content. */
export async function openKeys(envelope: EncryptedKeys, { key }: Pick<PassphraseKey, 'key'>, read: (raw: unknown) => BackupKey[] | undefined): Promise<BackupKey[] | undefined> {
    try {
        const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(envelope.iv) }, key, fromBase64(envelope.data))
        return read(JSON.parse(new TextDecoder().decode(data)))
    } catch {
        return undefined
    }
}
