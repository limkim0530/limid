import { backupKeysSchema, encryptedKeysSchema } from '@limid/contracts/backup-keys'
import { describe, expect, it } from 'vitest'
import { derivePassphraseKey, openKeys, sealKeys } from './sealed-keys'

const KEYS = [{ providerId: 'p1', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-1' }]
const read = (raw: unknown) => backupKeysSchema.safeParse(raw).data

describe('sealed API keys', () => {
    it('keeps the salt of a passphrase and never repeats the initialization vector', async () => {
        const own = await derivePassphraseKey('correct horse')
        const [first, second] = [await sealKeys(KEYS, own), await sealKeys(KEYS, own)]
        expect(encryptedKeysSchema.parse(first)).toEqual(first)
        expect([first.salt, second.salt]).toEqual([own.salt, own.salt])
        expect(first.iv).not.toBe(second.iv)
        expect(await openKeys(second, own, read)).toEqual(KEYS)
        // Another device with the same passphrase gets the same key from the envelope.
        expect(await openKeys(first, await derivePassphraseKey('correct horse', first), read)).toEqual(KEYS)
        expect(await openKeys(first, await derivePassphraseKey('battery staple', first), read)).toBeUndefined()
    })

    it('gives the key away neither directly nor through a copy', async () => {
        const { key } = structuredClone(await derivePassphraseKey('correct horse'))
        await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow()
        await expect(crypto.subtle.exportKey('jwk', key)).rejects.toThrow()
    })

    it('refuses content that is not a list of keys', async () => {
        const own = await derivePassphraseKey('correct horse')
        expect(await openKeys(await sealKeys([{ providerId: '', baseUrl: '', apiKey: '' }], own), own, read)).toBeUndefined()
    })
})
