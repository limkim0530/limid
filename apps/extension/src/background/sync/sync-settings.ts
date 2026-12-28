import type { Settings } from '@limid/contracts'
import { SETTINGS_FORMAT, upgradeStored } from '@limid/contracts/stored-formats'
import type { SyncBlockResult } from '@limid/contracts/sync'
import { adoptSettings, canonicalJson, mergeKeys, mergeSettings, portableSettings, providerKeys, type SettingsMergeRules, type SettingsSide } from '@limid/core/sync'
import { sameAddress } from '@limid/provider-clients/shared'
import { sha256Hex } from '../../platform/chrome/storage/indexeddb-database'
import type { KeysStatus } from '../../platform/chrome/storage/indexeddb-sync-state'
import { sealKeys } from '../../platform/crypto/sealed-keys'
import { readCloudFile, readKnown, writeCloudFile } from './cloud-file'
import { contended, readChanged, SYNC_ROUNDS, type SyncContext } from './sync-context'
import { readCloudKeys, readEnvelope } from './sync-keys'
import type { SyncRuntimeDeps } from './sync-runtime-api'

const NAME = 'settings.json'
const same = (left: unknown, right: unknown): boolean => canonicalJson(left) === canonicalJson(right)

/**
 * Merges the settings, or names the parts the user has to decide about. With `withKeys` the API keys follow the merged
 * providers; without, the encrypted ones in the file stay as they are.
 */
export async function syncSettings(deps: SyncRuntimeDeps, context: SyncContext, { prefer, withKeys }: { prefer?: SettingsSide | undefined; withKeys: boolean }): Promise<SyncBlockResult> {
    const { folder, state, header } = context
    const { settings, schemas, defaultSettings } = deps
    const defaults = portableSettings(defaultSettings)
    const read = (raw: unknown): Settings | undefined => { const parsed = schemas.settings.safeParse(upgradeStored(SETTINGS_FORMAT, raw)); return parsed.success ? parsed.data : undefined }
    const rules: SettingsMergeRules = { complete: (merged) => read(deps.completeSettings(merged)), pristine: (candidate) => same(candidate, defaults) }
    let pulled = 0
    const fingerprint = (own: Settings): Promise<string> => sha256Hex(canonicalJson([portableSettings(own), withKeys ? providerKeys(own.providers) : false]))
    /** `own` is what this device holds after both sides are the same. */
    const complete = async (own: Settings, etag: string | undefined, keys: KeysStatus): Promise<void> =>
        state.save('settings', portableSettings(own), { seen: etag === undefined ? undefined : { etag, here: await fingerprint(own), overflow: 0, ...(keys ? { keys } : {}) } })
    const done = async (uploaded: number, keys?: KeysStatus): Promise<SyncBlockResult> => {
        const missingKeys = (await settings.load()).providers.filter(deps.isApiKeyMissing).map(({ name }) => name)
        return { status: 'done', added: 0, updated: pulled, removed: 0, uploaded, overflow: 0, ...(missingKeys.length > 0 ? { missingKeys } : {}), ...(keys ? { keys } : {}) }
    }

    const start = await readChanged(context, 'settings', async () => fingerprint(await settings.load()))
    if ('seen' in start) return done(0, start.seen.keys)
    let { file } = start
    for (let round = 0; round < SYNC_ROUNDS; round++) {
        const content = readCloudFile(file?.text, 'settings'), envelope = readEnvelope(deps, content)
        const current = await settings.load(), local = portableSettings(current)
        let next = local, cloud: Settings | undefined
        if (content) {
            // A key in the file, e.g. from a backup put there by hand, is not used.
            cloud = portableSettings(readKnown(content.content, schemas.settings, SETTINGS_FORMAT))
            const synced = read((await state.read('settings')).synced)
            const merge = mergeSettings(synced, local, cloud, rules, prefer)
            if (merge.conflicts) return { status: 'conflict', parts: merge.conflicts, first: synced === undefined }
            next = merge.settings
        } else if (rules.pristine(local)) return done(0)

        let own = same(next, local) ? current : adoptSettings(next, current, sameAddress), sealed = envelope
        const vault = withKeys ? await state.vault() : undefined, both = await readCloudKeys(deps, vault, envelope)
        const status = both ? undefined : withKeys ? 'locked' as const : envelope && 'available' as const
        if (vault && both) {
            own = { ...own, providers: mergeKeys({ current: current.providers, merged: own.providers, ...both, sameAddress }) }
            const keys = providerKeys(own.providers)
            if (envelope?.salt !== vault.salt || !same(keys, both.cloud)) sealed = await sealKeys(keys, vault)
        }
        const remember = async (): Promise<void> => { if (vault && both) await state.saveVault({ key: vault.key, salt: vault.salt, iterations: vault.iterations, synced: sealed }) }
        if (!same(own, current)) {
            try {
                await settings.save(own)
            } catch (cause) {
                // Changed on this device in the meantime: merge that as well.
                if (cause instanceof Error && cause.name === 'SettingsConflictError') continue
                throw cause
            }
            pulled = 1
        }
        if (cloud) {
            if (same(next, cloud) && sealed === envelope) {
                await remember()
                await complete(own, file?.etag, status)
                return done(0, status)
            }
            // This device now contains the cloud copy, so from here on only what differs from it is a change, even if the upload fails.
            await state.save('settings', cloud)
            if (vault && both && envelope?.salt === vault.salt) await state.saveVault({ ...vault, synced: envelope })
        }
        const written = await folder.write(NAME, writeCloudFile('settings', next, header(), { encryptedKeys: sealed }), file)
        if (written.written) {
            await remember()
            await complete(own, written.etag, status)
            return done(1, status)
        }
        file = written.current
    }
    throw contended()
}
