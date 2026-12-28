import { backupKeysSchema, type BackupKey, type EncryptedKeys } from '@limid/contracts/backup'
import { derivePassphraseKey, openKeys, sealKeys } from '../../../platform/crypto/sealed-keys'

/** Encrypts the API keys of a backup with a passphrase. Only the settings page runs it. */
export async function encryptKeys(keys: readonly BackupKey[], passphrase: string): Promise<EncryptedKeys> {
    return sealKeys(keys, await derivePassphraseKey(passphrase))
}

/** Undefined for a wrong passphrase and for damaged data. */
export async function decryptKeys(envelope: EncryptedKeys, passphrase: string): Promise<BackupKey[] | undefined> {
    try {
        return await openKeys(envelope, await derivePassphraseKey(passphrase, envelope), (raw) => {
            const parsed = backupKeysSchema.safeParse(raw)
            return parsed.success ? parsed.data : undefined
        })
    } catch {
        return undefined
    }
}
