import { describe, expect, it } from 'vitest'
import { encryptedKeysSchema } from '@limid/contracts/backup'
import { decryptKeys, encryptKeys } from './key-envelope'

const KEYS = [{ providerId: 'p1', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-密钥-1' }, { providerId: 'p2', baseUrl: 'http://localhost:8080', apiKey: 'k'.repeat(4096) }]

describe('encrypted API keys of a backup', () => {
    it('returns the keys for the same passphrase only, and writes a different block each time', async () => {
        const envelope = await encryptKeys(KEYS, 'correct horse')
        expect(encryptedKeysSchema.parse(envelope)).toEqual(envelope)
        expect(envelope.iterations).toBe(600_000)
        expect(atob(envelope.data)).not.toContain('sk-')
        expect(await decryptKeys(envelope, 'correct horse')).toEqual(KEYS)
        expect(await decryptKeys(envelope, 'correct horsE')).toBeUndefined()
        const again = await encryptKeys(KEYS, 'correct horse')
        expect(new Set([envelope.salt, again.salt, envelope.iv, again.iv, envelope.data, again.data]).size).toBe(6)
    })

    it('accepts the same characters typed as other code points', async () => {
        expect(await decryptKeys(await encryptKeys(KEYS, 'cafe\u0301 wide'), 'caf\u00e9 wide')).toEqual(KEYS)
    })

    it('refuses changed or damaged data like a wrong passphrase', async () => {
        const envelope = await encryptKeys(KEYS, 'correct horse')
        const flip = (text: string): string => (text.startsWith('A') ? 'B' : 'A') + text.slice(1)
        for (const damaged of [{ data: flip(envelope.data) }, { iv: flip(envelope.iv) }, { salt: flip(envelope.salt) }, { iterations: 600_001 }, { data: 'A' }]) {
            expect(await decryptKeys({ ...envelope, ...damaged }, 'correct horse')).toBeUndefined()
        }
    })
})
