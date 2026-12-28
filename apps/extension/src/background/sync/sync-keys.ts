import type { BackupKey, EncryptedKeys } from '@limid/contracts/backup-keys'
import { TranslationError } from '@limid/core'
import type { KeyVault, SyncStateStore } from '../../platform/chrome/storage/indexeddb-sync-state'
import { derivePassphraseKey, openKeys, sealKeys } from '../../platform/crypto/sealed-keys'
import { readCloudFile, readKnown } from './cloud-file'
import type { SyncRuntimeDeps } from './sync-runtime-api'

type Schemas = Pick<SyncRuntimeDeps, 'schemas'>
const opened = ({ schemas }: Schemas, envelope: EncryptedKeys, key: Pick<KeyVault, 'key'>): Promise<BackupKey[] | undefined> => openKeys(envelope, key, (raw) => {
    const parsed = schemas.keys.safeParse(raw)
    return parsed.success ? parsed.data : undefined
})

export const readEnvelope = ({ schemas }: Schemas, content: ReturnType<typeof readCloudFile>): EncryptedKeys | undefined =>
    content?.encryptedKeys === undefined ? undefined : readKnown(content.encryptedKeys, schemas.encryptedKeys)

/** The keys in the cloud and those both sides had last; undefined when this device cannot open them. */
export async function readCloudKeys(deps: Schemas, vault: KeyVault | undefined, envelope: EncryptedKeys | undefined): Promise<{ cloud: BackupKey[]; synced: BackupKey[] } | undefined> {
    if (!vault) return undefined
    // Missing keys are not cleared ones: what this device has goes there again.
    if (!envelope || envelope.salt === vault.replaces) return { cloud: [], synced: [] }
    const cloud = envelope.salt === vault.salt ? await opened(deps, envelope, vault) : undefined
    return cloud && { cloud, synced: vault.synced ? await opened(deps, vault.synced, vault) ?? [] : [] }
}

/** Checks the passphrase against the keys in the cloud, or starts new ones; nothing is kept of a wrong one. */
export async function unlockKeys(deps: Schemas, state: SyncStateStore, text: string | undefined, { passphrase, replace }: { passphrase: string; replace: boolean }): Promise<void> {
    const envelope = readEnvelope(deps, readCloudFile(text, 'settings'))
    if (!envelope || replace) {
        await state.saveVault({ ...await derivePassphraseKey(passphrase), replaces: envelope?.salt })
        return
    }
    const vault = await derivePassphraseKey(passphrase, envelope)
    if (!await opened(deps, envelope, vault)) throw new TranslationError('CONFIG_INVALID', 'The passphrase does not open the keys on the server.', { reason: 'sync-passphrase' })
    // The passphrase was changed on another device: which side changed a key since then is still known.
    const former = await state.vault(), synced = former?.synced && await opened(deps, former.synced, former)
    await state.saveVault({ ...vault, synced: synced && await sealKeys(synced, vault) })
}
