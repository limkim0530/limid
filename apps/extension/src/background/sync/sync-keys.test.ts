import 'fake-indexeddb/auto'
import { DEFAULT_SETTINGS, type Settings } from '@limid/contracts'
import { readBackup } from '@limid/contracts/backup'
import { backupKeysSchema, type EncryptedKeys } from '@limid/contracts/backup-keys'
import { describe, expect, it } from 'vitest'
import { derivePassphraseKey, openKeys } from '../../platform/crypto/sealed-keys'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { syncDevice } from '../../test-utils/sync-device'
import { MemoryWebdav } from '../../test-utils/webdav'

const SETTINGS_ONLY = { settings: true, vocabulary: false, history: false }
const PASSPHRASE = 'correct horse', OTHER = 'battery staple'
type Device = ReturnType<typeof syncDevice>

function setup(first: Settings = TEST_SETTINGS, second?: Settings) {
    const server = new MemoryWebdav(), clock = { now: 1_000_000 }
    return { server, a: syncDevice(server, clock, first), b: syncDevice(server, clock, second) }
}
const turnOn = (device: Device, passphrase = PASSPHRASE, replace = false) => device.ask({ version: 1, type: 'sync.keys', payload: { on: true, passphrase, replace } })
const turnOff = (device: Device) => device.ask({ version: 1, type: 'sync.keys', payload: { on: false } })
const enter = (apiKey: string) => (settings: Settings): Settings => ({ ...settings, providers: settings.providers.map((provider) => ({ ...provider, apiKey })) })
const limit = (maxItems: number) => (settings: Settings): Settings => ({ ...settings, history: { ...settings.history, maxItems } })
const keyOf = async (device: Device) => (await device.repository.load()).providers[0]?.apiKey
const envelopeOf = (server: MemoryWebdav) => server.json('settings.json').encryptedKeys as EncryptedKeys | undefined
const keysOn = async (server: MemoryWebdav, passphrase = PASSPHRASE) => {
    const envelope = envelopeOf(server)
    return envelope && (await openKeys(envelope, await derivePassphraseKey(passphrase, envelope), (raw) => backupKeysSchema.parse(raw)))?.map(({ apiKey }) => apiKey)
}
/** Both connected and with the same keys. */
async function shared() {
    const all = setup()
    await all.a.connect(SETTINGS_ONLY); await turnOn(all.a)
    await all.b.connect(SETTINGS_ONLY); await turnOn(all.b)
    return all
}

describe('turning key sync on', () => {
    it('stores the keys encrypted, and a new device gets them with the same passphrase', async () => {
        const { server, a, b } = setup()
        expect((await a.connect(SETTINGS_ONLY)).connection?.keys).toBe(false)
        expect(server.json('settings.json')).not.toHaveProperty('encryptedKeys')
        const states = [await turnOn(a)]
        expect(states[0]).toMatchObject({ connection: { keys: true }, results: { settings: { status: 'done', uploaded: 1 } } })
        const read = readBackup(server.json('settings.json'))
        expect(read.ok && [read.file.includesApiKeys, read.file.encryptedKeys]).toEqual([true, envelopeOf(server)])
        expect(await keysOn(server)).toEqual(['sk-test-secret'])

        states.push(await b.connect(SETTINGS_ONLY))
        expect(states[1]?.results.settings).toMatchObject({ missingKeys: ['Test Provider'], keys: 'available' })
        states.push(await turnOn(b), await b.ask({ version: 1, type: 'sync.status' }))
        expect(states[2]?.results.settings).toEqual({ status: 'done', added: 0, updated: 1, removed: 0, uploaded: 0, overflow: 0 })
        expect(await keyOf(b)).toBe('sk-test-secret')
        for (const text of [JSON.stringify(states), JSON.stringify([a.stored(), b.stored()]), JSON.stringify(server.requests), [...server.files.values()].map((file) => file.text).join()]) {
            expect(text).not.toContain('sk-test-secret')
            expect(text).not.toContain(PASSPHRASE)
        }
    })

    it('changes nothing for a wrong passphrase, and can be tried again', async () => {
        const { server, a, b } = setup(TEST_SETTINGS, enter('key-b')(TEST_SETTINGS))
        await a.connect(SETTINGS_ONLY); await turnOn(a)
        await b.connect(SETTINGS_ONLY)
        const stored = b.stored(), envelope = envelopeOf(server)
        await expect(turnOn(b, OTHER)).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'sync-passphrase' })
        expect(b.stored()).toEqual(stored)
        await b.sync()
        expect([await keyOf(b), envelopeOf(server)]).toEqual(['key-b', envelope])
        // Where both have a key, the server's is used.
        await turnOn(b)
        expect(await keyOf(b)).toBe('sk-test-secret')
    })

    it('stays off when the server cannot be reached', async () => {
        const { server, a } = setup()
        await a.connect(SETTINGS_ONLY)
        server.before = () => ({ status: 500 })
        await expect(turnOn(a)).rejects.toMatchObject({ reason: 'sync-server' })
        server.before = undefined
        expect((await a.sync()).connection?.keys).toBe(false)
        expect(envelopeOf(server)).toBeUndefined()
    })

    it('leaves everything in place when it is turned off again', async () => {
        const { server, a, b } = await shared()
        const envelope = envelopeOf(server)
        expect(await turnOff(b)).toMatchObject({ connection: { keys: false }, results: { settings: { keys: 'available' } } })
        await b.change(enter('key-b')); await b.change(limit(500))
        expect((await b.sync()).results.settings).toMatchObject({ uploaded: 1, keys: 'available' })
        expect([await keyOf(b), envelopeOf(server)]).toEqual(['key-b', envelope])
        await a.sync()
        expect(await a.repository.load()).toMatchObject({ providers: [{ apiKey: 'sk-test-secret' }], history: { maxItems: 500 } })
    })

    it('ends with the settings, and with another connection', async () => {
        const { server, a, b } = await shared()
        const words = { settings: false, vocabulary: true, history: false }
        expect((await a.ask({ version: 1, type: 'sync.blocks', payload: words })).connection?.keys).toBe(false)
        expect((await a.ask({ version: 1, type: 'sync.blocks', payload: SETTINGS_ONLY })).connection?.keys).toBe(false)
        expect((await b.connect(SETTINGS_ONLY)).connection?.keys).toBe(true)
        server.credentials = 'second:secret'
        expect((await b.connect(SETTINGS_ONLY, { username: 'second' })).connection?.keys).toBe(false)
    })
})

describe('changed keys', () => {
    it('passes a new and a cleared key on, and uses the server’s after two changes', async () => {
        const { server, a, b } = await shared()
        await a.change(enter('key-a')); await a.sync(); await b.sync()
        expect(await keyOf(b)).toBe('key-a')
        await a.change(enter('key-1')); await b.change(enter('key-2'))
        await a.sync(); await b.sync(); await a.sync()
        expect([await keyOf(a), await keyOf(b)]).toEqual(['key-1', 'key-1'])
        await b.change(enter('')); await b.sync(); await a.sync()
        expect([await keyOf(a), await keysOn(server)]).toEqual(['', []])
    })

    it('writes nothing while the keys stay the same', async () => {
        const { server, a, b } = await shared()
        server.requests.length = 0
        await a.sync(); await b.sync(); await a.sync()
        expect(server.take('PUT')).toEqual([])
    })

    it('does not take a missing file, or one without keys, for cleared keys', async () => {
        const { server, a, b } = await shared()
        server.files.clear()
        await a.sync()
        expect(await keysOn(server)).toEqual(['sk-test-secret'])
        server.put('settings.json', { ...server.json('settings.json'), encryptedKeys: undefined, includesApiKeys: false })
        await b.sync()
        expect([await keyOf(b), await keysOn(server)]).toEqual(['sk-test-secret', ['sk-test-secret']])
    })

    it('does not send a key to a changed address, and passes on the one entered for it', async () => {
        const { a, b } = await shared()
        const move = (settings: Settings): Settings => ({ ...settings, providers: settings.providers.map((provider) => ({ ...provider, baseUrl: 'https://other.example/v1', apiKey: '' })) })
        await a.change(move); await a.sync()
        expect((await b.sync()).results.settings).toMatchObject({ missingKeys: ['Test Provider'] })
        expect(await b.repository.load()).toMatchObject({ providers: [{ baseUrl: 'https://other.example/v1', apiKey: '' }] })
        await a.change(enter('key-new')); await a.sync(); await b.sync()
        expect(await keyOf(b)).toBe('key-new')
    })

    it('waits for the decision about the settings, and restores the keys after a reset', async () => {
        const { a, b } = await shared()
        await a.change(enter('key-a')); await a.sync()
        await b.change(({ revision }) => ({ ...DEFAULT_SETTINGS, revision }))
        expect((await b.sync()).results.settings).toMatchObject({ status: 'conflict' })
        expect((await b.repository.load()).providers).toEqual([])
        await b.sync('cloud')
        expect(await keyOf(b)).toBe('key-a')
    })

    it('keeps a key changed here after an upload failed', async () => {
        const { server, a, b } = await shared()
        await a.change(enter('key-a')); await a.sync()
        await b.change(limit(500))
        server.before = ({ method }) => method === 'PUT' ? { status: 500 } : undefined
        await b.sync()
        expect(await keyOf(b)).toBe('key-a')
        server.before = undefined
        await b.change(enter('key-b')); await b.sync(); await a.sync()
        expect([await keyOf(a), await keyOf(b)]).toEqual(['key-b', 'key-b'])
    })
})

describe('a new passphrase', () => {
    it('locks the other devices until they have it, and loses nothing changed meanwhile', async () => {
        const { server, a, b } = await shared()
        await turnOff(a)
        await turnOn(a, OTHER, true)
        expect([await keysOn(server), await keysOn(server, OTHER)]).toEqual([undefined, ['sk-test-secret']])
        const envelope = envelopeOf(server)
        await b.change(enter('key-b')); await b.change(limit(500))
        expect((await b.sync()).results.settings).toMatchObject({ status: 'done', uploaded: 1, keys: 'locked' })
        expect([await keyOf(b), envelopeOf(server)]).toEqual(['key-b', envelope])
        await expect(turnOn(b)).rejects.toMatchObject({ reason: 'sync-passphrase' })
        expect((await turnOn(b, OTHER)).results.settings).not.toHaveProperty('keys')
        await a.sync()
        expect([await keyOf(a), await keyOf(b), await keysOn(server, OTHER)]).toEqual(['key-b', 'key-b', ['key-b']])
    })

    it('replaces keys nobody can open any more, also when the first upload fails', async () => {
        const { server, a, b } = await shared()
        await a.change(enter('key-a')); await turnOff(a)
        server.before = ({ method }) => method === 'PUT' ? { status: 500 } : undefined
        await turnOn(a, OTHER, true)
        server.before = undefined
        expect(await keysOn(server)).toEqual(['sk-test-secret'])
        await a.sync()
        expect(await keysOn(server, OTHER)).toEqual(['key-a'])
        // The other one forgot it as well.
        await turnOn(b, 'a third passphrase', true)
        expect([await keyOf(b), await keysOn(server, 'a third passphrase')]).toEqual(['sk-test-secret', ['sk-test-secret']])
    })

    it('treats damaged keys as locked and refuses ones it does not know', async () => {
        const { server, a } = await shared()
        const file = server.json('settings.json'), envelope = envelopeOf(server)!
        server.put('settings.json', { ...file, encryptedKeys: { ...envelope, data: `${envelope.data.startsWith('A') ? 'B' : 'A'}${envelope.data.slice(1)}` } })
        expect((await a.sync()).results.settings).toMatchObject({ status: 'done', keys: 'locked' })
        expect(await keyOf(a)).toBe('sk-test-secret')
        const unknown = { ...file, encryptedKeys: { ...envelope, hint: 'x' } }
        server.put('settings.json', unknown)
        expect((await a.sync()).results.settings).toMatchObject({ status: 'failed', error: { reason: 'sync-cloud-newer' } })
        expect(server.json('settings.json')).toEqual(unknown)
    })
})

describe('automatic runs with keys', () => {
    it('encrypts after a restart, downloads nothing without a change, and still says that a passphrase is needed', async () => {
        const { server, a, b } = await shared()
        await a.sync()
        a.restart(); b.restart()
        const bodies: number[] = [], handle = server.handle.bind(server)
        server.handle = async (request) => { const reply = await handle(request); if (request.method === 'GET') bodies.push(reply.status); return reply }
        await a.alarm(); await b.alarm()
        expect(bodies.splice(0)).toEqual([304, 304])
        // Only the key changes, which the settings in the file do not show.
        await a.change(enter('key-a')); await a.alarm(); await b.alarm()
        expect(await keyOf(b)).toBe('key-a')
        await turnOn(a, OTHER, true)
        await b.alarm()
        bodies.length = 0
        await b.alarm()
        expect(bodies).toEqual([304])
        expect(b.stored()?.results.settings).toMatchObject({ keys: 'locked' })
    })
})
