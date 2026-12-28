import 'fake-indexeddb/auto'
import { settingsSchema, type Settings } from '@limid/contracts'
import { readBackup } from '@limid/contracts/backup'
import { BACKUP_FILE_FORMAT, HISTORY_FORMAT, SETTINGS_FORMAT, SYNC_FORMAT, VOCABULARY_FORMAT } from '@limid/contracts/stored-formats'
import { syncResponseSchema } from '@limid/contracts/sync'
import { describe, expect, it, vi } from 'vitest'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { listStep, olderSettings, readSample, settingsStep } from '../../test-utils/older-format'
import { ALL_BLOCKS, syncDevice } from '../../test-utils/sync-device'
import { MemoryWebdav, type WebdavRequest } from '../../test-utils/webdav'

const FOLDER = '/dav/limid/'
function setup(first: Settings | undefined = TEST_SETTINGS, second?: Settings) {
    const server = new MemoryWebdav(), clock = { now: 1_000_000 }
    return { server, clock, a: syncDevice(server, clock, first), b: syncDevice(server, clock, second) }
}
const only = (block: keyof typeof ALL_BLOCKS) => ({ settings: false, vocabulary: false, history: false, [block]: true })
/** Runs once, just before the server handles the matching request. */
const beforeOnce = (server: MemoryWebdav, matches: (request: WebdavRequest) => boolean, action: () => void | Promise<void>): void => {
    server.before = async (request) => {
        if (!matches(request)) return undefined
        server.before = undefined
        await action()
        return undefined
    }
}
const limit = (maxItems: number) => (settings: Settings): Settings => ({ ...settings, history: { ...settings.history, maxItems } })
const putOf = (name: string) => ({ method, path }: WebdavRequest): boolean => method === 'PUT' && path.endsWith(name)

describe('connecting', () => {
    it('stores one importable backup per block, without keys or anything that belongs to this device', async () => {
        const { server, a } = setup({ ...TEST_SETTINGS, speech: { ...TEST_SETTINGS.speech, voices: [{ language: 'en', voiceURI: 'Aria' }] }, sites: { ...TEST_SETTINGS.sites, paused: true } })
        await a.collect('apple')
        await a.translate('hello')
        const state = await a.connect()
        expect(state).toMatchObject({ running: false, connection: { url: 'https://cloud.example/dav', username: 'user', blocks: ALL_BLOCKS }, syncedAt: expect.any(Number) as number,
            results: { settings: { status: 'done', uploaded: 1 }, vocabulary: { status: 'done', uploaded: 1 }, history: { status: 'done', uploaded: 1 } } })
        for (const block of ['settings', 'vocabulary', 'history'] as const) {
            const read = readBackup(server.json(`${block}.json`))
            expect(read.ok && Object.keys(read.file)).toEqual(expect.arrayContaining([block]))
        }
        expect(server.json('settings.json')).toMatchObject({ includesApiKeys: false, settings: { revision: 0, speech: { voices: [] }, sites: { paused: false } } })
        expect([...server.files.values()].map(({ text }) => text).join()).not.toContain('sk-test-secret')
    })

    it('never gives the password back', async () => {
        const { a } = setup()
        const states = [await a.connect(), await a.ask({ version: 1, type: 'sync.status' }), await a.sync()]
        expect(JSON.stringify(states)).not.toContain('secret')
        expect(a.stored()?.password).toBe('secret')
        for (const payload of states) expect(syncResponseSchema.safeParse({ version: 1, type: 'sync.state', payload }).success).toBe(true)
    })

    it.each([
        ['a wrong password', { password: 'wrong' }, 'sync-auth'],
        ['a missing parent folder', { url: 'https://cloud.example/other/place' }, 'sync-no-folder'],
        ['an address that is not allowed', { url: 'http://cloud.example/dav' }, 'sync-address'],
        ['no address', { url: 'nonsense' }, 'sync-address'],
    ])('saves nothing after %s', async (_case, payload, reason) => {
        const { a } = setup()
        await expect(a.connect(ALL_BLOCKS, payload)).rejects.toMatchObject({ reason })
        expect(a.stored()).toBeUndefined()
        expect(await a.ask({ version: 1, type: 'sync.status' })).toEqual({ running: false, results: {} })
    })

    it('saves nothing when the server turns out not to store files', async () => {
        const { server, a } = setup()
        server.before = ({ method }) => method === 'GET' ? { status: 404 } : { status: 405 }
        await expect(a.connect()).rejects.toMatchObject({ reason: 'sync-not-webdav' })
        expect(a.stored()).toBeUndefined()
    })

    it('keeps the working connection when a change to it fails, and needs the password again for another address or user', async () => {
        const { server, a } = setup()
        await a.connect()
        const before = a.stored()
        await expect(a.connect(ALL_BLOCKS, { password: 'wrong' })).rejects.toMatchObject({ reason: 'sync-auth' })
        const connect = (payload: { url: string; username: string }) => a.ask({ version: 1, type: 'sync.connect', payload: { ...payload, blocks: ALL_BLOCKS } })
        await expect(connect({ url: 'https://cloud.example/dav', username: 'other' })).rejects.toMatchObject({ reason: 'sync-password' })
        await expect(connect({ url: 'https://elsewhere.example/dav', username: 'user' })).rejects.toMatchObject({ reason: 'sync-password' })
        expect(a.stored()).toEqual(before)
        server.requests.length = 0
        expect(await connect({ url: 'https://cloud.example/dav/', username: 'user' })).toMatchObject({ connection: { username: 'user' } })
    })

    it('needs no login, also when an existing connection is changed to that', async () => {
        const { server, a } = setup()
        await a.collect('apple')
        await a.connect()
        const anonymous = (url: string) => a.ask({ version: 1, type: 'sync.connect', payload: { url, username: '', blocks: ALL_BLOCKS } })
        await expect(anonymous('https://cloud.example/dav')).rejects.toMatchObject({ reason: 'sync-auth' })
        expect(a.stored()?.username).toBe('user')
        server.credentials = undefined
        server.folders.add('/dav/other/')
        for (const url of ['https://cloud.example/dav', 'https://cloud.example/dav/other', 'https://cloud.example/dav/other']) {
            server.requests.length = 0
            expect(await anonymous(url)).toMatchObject({ connection: { username: '' }, results: { vocabulary: { status: 'done' } } })
            expect(server.requests.length).toBeGreaterThan(1)
            expect(server.requests.filter(({ headers }) => 'authorization' in headers)).toEqual([])
        }
        expect(a.stored()).toMatchObject({ url: 'https://cloud.example/dav/other', username: '', password: '' })
    })

    it('restores a new device, which then only needs its keys', async () => {
        const { a, b } = setup()
        await a.collect('apple')
        await a.translate('hello')
        await a.star('hello')
        await a.connect()
        const state = await b.connect()
        expect(state.results).toMatchObject({ settings: { updated: 1, uploaded: 0, missingKeys: ['Test Provider'] }, vocabulary: { added: 1, uploaded: 0 }, history: { added: 1, uploaded: 0 } })
        expect(await b.words()).toEqual(['apple'])
        expect(await b.records()).toEqual(['hello*'])
        expect(await b.repository.load()).toMatchObject({ defaultProviderId: 'p1', providers: [{ id: 'p1', apiKey: '' }] })
        expect(b.notify.vocabulary).toHaveBeenCalledOnce()
        expect(b.notify.history).toHaveBeenCalledOnce()
    })

    it('does not upload the settings of a device nobody has set up yet', async () => {
        const { server, b } = setup()
        await b.connect()
        expect(server.files.size).toBe(0)
    })
})

describe('words and history of two devices', () => {
    it('ends with the same entries, and is quiet when nothing changed', async () => {
        const { server, a, b } = setup(TEST_SETTINGS, TEST_SETTINGS)
        await a.collect('apple')
        await b.collect('pear')
        await a.connect(); await b.connect(); await a.sync()
        expect(await a.words()).toEqual(['apple', 'pear'])
        expect(await b.words()).toEqual(['apple', 'pear'])
        server.requests.length = 0
        a.notify.vocabulary.mockClear()
        expect((await a.sync()).results.vocabulary).toEqual({ status: 'done', added: 0, updated: 0, removed: 0, uploaded: 0, overflow: 0 })
        await b.sync()
        expect(server.take('PUT')).toEqual([])
        expect(a.notify.vocabulary).not.toHaveBeenCalled()
    })

    it('deletes on every device what was deleted on one', async () => {
        const { server, a, b } = setup()
        for (const term of ['apple', 'pear', 'plum']) await a.collect(term)
        await a.connect(); await b.connect()
        await b.forget('apple')
        expect((await b.sync()).results.vocabulary).toMatchObject({ uploaded: 1 })
        expect((server.json('vocabulary.json').deleted as string[])).toHaveLength(1)
        expect((await a.sync()).results.vocabulary).toMatchObject({ removed: 1, uploaded: 0 })
        expect(await a.words()).toEqual(['pear', 'plum'])

        await a.clearWords()
        await a.sync()
        expect((await b.sync()).results.vocabulary).toMatchObject({ removed: 2 })
        expect(await b.words()).toEqual([])
        expect(server.json('vocabulary.json')).toMatchObject({ vocabulary: [] })
    })

    it('keeps a word that was deleted on one device and changed on the other, or collected again', async () => {
        const { a, b } = setup()
        await a.collect('apple'); await a.collect('pear')
        await a.connect(); await b.connect()
        await a.forget('apple')
        await b.collect('apple', 'new explanation')
        await a.forget('pear')
        await a.collect('pear', 'again')
        await a.sync(); await b.sync(); await a.sync()
        expect(await a.words()).toEqual(['apple', 'pear'])
        expect(await b.words()).toEqual(['apple', 'pear'])
        expect((await a.word('apple'))?.description).toBe('new explanation')
        expect((await b.word('pear'))?.description).toBe('again')
    })

    it('passes unstarring on, and does not take a full history for deletions', async () => {
        const { a, b } = setup()
        for (const text of ['one', 'two', 'three']) await a.translate(text)
        await a.star('one')
        await a.connect(); await b.connect()
        await a.star('one', false)
        await a.sync(); await b.sync()
        expect(await b.records()).toEqual(['one', 'three', 'two'])
        // Recording with a limit of two drops the oldest entries here, not in the cloud.
        await a.translate('four', {}, 2)
        expect(await a.records()).toEqual(['four', 'three'])
        await a.sync(); await b.sync()
        expect(await b.records()).toEqual(['four', 'one', 'three', 'two'])
    })

    it('keeps everything when the cloud files disappear', async () => {
        const { server, a, b } = setup()
        await a.collect('apple')
        await a.connect(); await b.connect()
        server.files.clear()
        server.folders.delete(FOLDER)
        await b.sync()
        expect(await b.words()).toEqual(['apple'])
        expect(server.json('vocabulary.json')).toMatchObject({ vocabulary: [{ term: 'apple' }] })
    })

    it('fills a new folder in an automatic run, and asks no device anything', async () => {
        const { server, a, b } = setup()
        await a.collect('apple'); await a.translate('Hello'); await a.star('Hello')
        await a.connect(); await b.connect()
        // What both devices find after the sync folder got another name.
        server.files.clear()
        server.folders.delete(FOLDER)
        await b.change(limit(500))
        await a.alarm(); await b.alarm(); await a.alarm()
        for (const device of [a, b]) {
            expect([await device.words(), await device.records(), (await device.repository.load()).history.maxItems]).toEqual([['apple'], ['Hello*'], 500])
            expect(Object.values(device.stored()!.results).map((result) => result?.status)).toEqual(['done', 'done', 'done'])
        }
        expect([...server.files.keys()].sort()).toEqual(['history.json', 'settings.json', 'vocabulary.json'].map((name) => FOLDER + name))
    })

    it('gives an entry another id when this device already uses it', async () => {
        const { server, a, b } = setup()
        await a.collect('apple')
        await a.connect(only('vocabulary'))
        const own = await b.collect('pear')
        const file = server.json('vocabulary.json') as { vocabulary: { id: string }[] }
        server.put('vocabulary.json', { ...file, vocabulary: file.vocabulary.map((item) => ({ ...item, id: own.item.id })) })
        await b.connect(only('vocabulary'))
        expect(await b.words()).toEqual(['apple', 'pear'])
        expect((await b.word('pear'))?.id).toBe(own.item.id)
    })
})

describe('interruptions', () => {
    it('finishes after a failed upload without losing or repeating anything', async () => {
        const { server, a, b } = setup()
        await a.collect('apple'); await a.collect('pear')
        await a.connect(); await b.connect()
        await b.collect('plum'); await b.sync()
        await a.forget('apple')
        await a.collect('fig')
        server.before = (request) => putOf('vocabulary.json')(request) ? { status: 503 } : undefined
        const failed = await a.sync()
        expect(failed.error).toMatchObject({ reason: 'sync-server' })
        expect(failed.syncedAt).toBe(a.stored()?.syncedAt)
        expect(await a.words()).toEqual(['fig', 'pear', 'plum'])
        server.before = undefined
        a.restart()
        expect((await a.sync()).results.vocabulary).toMatchObject({ status: 'done', added: 0, uploaded: 2 })
        await b.sync()
        expect(await b.words()).toEqual(['fig', 'pear', 'plum'])
    })

    it.each(['strong', 'weakened', 'none', 'refused'] as const)('merges again when another device writes in between (%s ETags)', async (etags) => {
        const { server, a, b } = setup()
        server.etags = etags
        await a.collect('apple')
        await a.connect(only('vocabulary')); await b.connect(only('vocabulary'))
        await a.collect('fig'); await b.collect('plum'); await b.forget('apple')
        // Without usable ETags the content is compared right before writing, so the other device has to come before that.
        let reads = 0
        beforeOnce(server, ({ method }) => etags === 'none' ? method === 'GET' && ++reads === 2 : method === 'PUT', async () => { await b.sync() })
        expect((await a.sync()).results.vocabulary).toMatchObject({ status: 'done', added: 1, removed: 1, uploaded: 1 })
        await b.sync()
        expect(await a.words()).toEqual(['fig', 'plum'])
        expect(await b.words()).toEqual(['fig', 'plum'])
    })

    it('gives up on one block while others keep writing it, and finishes the rest', async () => {
        const { server, a } = setup()
        await a.collect('apple'); await a.translate('hello')
        const content = (time: number) => ({ format: 'limid-backup', formatVersion: 2, exportedAt: String(time), appVersion: '0.1.0', includesApiKeys: false, vocabulary: [] })
        let time = 0
        server.before = (request) => { if (putOf('vocabulary.json')(request)) server.put('vocabulary.json', content(++time)); return undefined }
        const state = await a.connect()
        expect(state.results).toMatchObject({ settings: { status: 'done' }, vocabulary: { status: 'failed', error: { reason: 'sync-contended' } }, history: { status: 'done' } })
        expect(state.syncedAt).toBeUndefined()
        expect(time).toBe(3)
    })

    it('leaves a file that stays locked for the next run, and finishes the rest', async () => {
        const { server, a } = setup()
        await a.collect('apple'); await a.translate('hello')
        await a.connect()
        await a.collect('pear'); await a.translate('bye')
        server.before = (request) => putOf('vocabulary.json')(request) ? { status: 423 } : undefined
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
            let state: Awaited<ReturnType<typeof a.sync>> | undefined
            void a.sync().then((next) => { state = next })
            await vi.waitFor(() => { vi.advanceTimersByTime(1000); expect(state).toBeDefined() })
            expect(state).not.toHaveProperty('error')
            expect(state?.results).toMatchObject({ vocabulary: { status: 'failed', error: { reason: 'sync-contended' } }, history: { status: 'done', uploaded: 1 } })
        } finally {
            vi.useRealTimers()
        }
        server.before = undefined
        expect((await a.sync()).results.vocabulary).toMatchObject({ status: 'done', uploaded: 1 })
    })

    it('notes a deletion made while the upload is running', async () => {
        const { server, a, b } = setup()
        await a.collect('apple'); await a.collect('pear')
        // Even during the first sync, when the connection is not saved yet.
        beforeOnce(server, putOf('vocabulary.json'), () => a.forget('apple'))
        await a.connect()
        expect(server.json('vocabulary.json')).toMatchObject({ vocabulary: [{ term: 'pear' }, { term: 'apple' }] })
        await b.connect()
        await a.sync(); await b.sync()
        expect(await a.words()).toEqual(['pear'])
        expect(await b.words()).toEqual(['pear'])
    })

    it('keeps the worker alive while a request is open, and only then', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
        try {
            const { server, a } = setup()
            let release: (() => void) | undefined
            server.before = ({ method }) => method === 'MKCOL' ? new Promise((resolve) => { release = () => resolve(undefined) }) : undefined
            const connecting = a.connect()
            await vi.waitFor(() => expect(release).toBeDefined())
            expect(await a.ask({ version: 1, type: 'sync.status' })).toMatchObject({ running: true })
            vi.advanceTimersByTime(40_000)
            expect(a.notify.keepAlive).toHaveBeenCalledTimes(2)
            release?.()
            expect(await connecting).toMatchObject({ running: false })
            vi.advanceTimersByTime(40_000)
            expect(a.notify.keepAlive).toHaveBeenCalledTimes(2)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('cloud files this version must not touch', () => {
    const file = (extra: Record<string, unknown>) => ({ format: 'limid-backup', formatVersion: 2, exportedAt: '', appVersion: '9.0.0', includesApiKeys: false, vocabulary: [], ...extra })
    it.each([
        ['a newer format', file({ formatVersion: 3 }), 'sync-cloud-newer'],
        ['a new part', file({ notes: [] }), 'sync-cloud-newer'],
        ['a new field of an entry', undefined, 'sync-cloud-newer'],
        ['another kind of file', { hello: 1 }, 'sync-cloud-invalid'],
        ['broken JSON', '{"format":', 'sync-cloud-invalid'],
        ['a damaged entry', file({ vocabulary: [{ schemaVersion: 1, term: 'x' }] }), 'sync-cloud-invalid'],
    ])('leaves %s as it is and syncs the rest', async (_case, content, reason) => {
        const { server, a, b } = setup()
        await b.collect('pear')
        await b.connect(only('vocabulary'))
        const real = server.json('vocabulary.json') as { vocabulary: object[] }
        const stored = content ?? { ...real, vocabulary: real.vocabulary.map((item) => ({ ...item, note: 'new' })) }
        server.put('vocabulary.json', stored)
        await a.collect('apple')
        expect((await a.connect()).results).toMatchObject({ settings: { status: 'done' }, vocabulary: { status: 'failed', error: { reason } }, history: { status: 'done' } })
        expect(server.files.get(`${FOLDER}vocabulary.json`)?.text).toBe(typeof stored === 'string' ? stored : JSON.stringify(stored))
        expect(await a.words()).toEqual(['apple'])
    })

    it('starts over from an empty file', async () => {
        const { server, a } = setup()
        await a.collect('apple')
        server.put('vocabulary.json', '')
        expect((await a.connect()).results.vocabulary).toMatchObject({ status: 'done', uploaded: 1 })
    })

    it('does not trust the keys of entries or providers in a file', async () => {
        const { server, a, b } = setup()
        await a.collect('apple')
        await a.connect()
        const words = server.json('vocabulary.json') as { vocabulary: object[] }, settings = server.json('settings.json') as { settings: Settings }
        server.put('vocabulary.json', { ...words, vocabulary: words.vocabulary.map((item) => ({ ...item, dedupeKey: 'f'.repeat(64) })) })
        server.put('settings.json', { ...settings, settings: { ...settings.settings, providers: settings.settings.providers.map((provider) => ({ ...provider, apiKey: 'planted' })) } })
        await b.collect('apple')
        await b.connect()
        expect(await b.words()).toEqual(['apple'])
        expect((await b.repository.load()).providers[0]?.apiKey).toBe('')
    })
})

describe('data of an older version', () => {
    const rename = (name: string) => (settings: Settings): Settings => ({ ...settings, providers: settings.providers.map((provider) => ({ ...provider, name })) })
    const text = (server: MemoryWebdav, name: string) => server.files.get(`${FOLDER}${name}`)?.text
    /** What a device that was not updated yet has left on the server. */
    const makeOlder = (server: MemoryWebdav): void => {
        const file = server.json('settings.json') as { settings: Settings }
        server.put('settings.json', { ...file, settings: olderSettings(file.settings) })
    }

    it('merges settings written by one, and rewrites the file only with a change', async () => {
        listStep(SETTINGS_FORMAT.steps, 2, settingsStep)
        const { server, a, b } = setup({ ...TEST_SETTINGS, selection: { inputControls: false, autoOpen: true } })
        await a.connect(only('settings'))
        makeOlder(server)
        const older = text(server, 'settings.json')
        // The field that is gone does not pass for one of a newer version.
        expect((await b.connect(only('settings'))).results.settings).toMatchObject({ status: 'done', updated: 1, uploaded: 0 })
        expect((await b.repository.load()).selection).toEqual({ inputControls: false, autoOpen: true })
        expect(text(server, 'settings.json')).toBe(older)
        await b.change(rename('Renamed'))
        expect((await b.sync()).results.settings).toMatchObject({ status: 'done', uploaded: 1 })
        expect(server.json('settings.json')).toMatchObject({ settings: { schemaVersion: 3, selection: { autoOpen: true } } })
        expect(text(server, 'settings.json')).not.toContain('triggers')
    })

    it('still knows what both sides had, so different changes are merged without a question', async () => {
        const { server, a, b } = setup()
        await a.connect(only('settings'))
        await b.connect(only('settings'))
        await b.change((settings) => ({ ...settings, rendering: { ...settings.rendering, markdown: false } }))
        await b.sync()
        await a.change(rename('Renamed'))
        // Device A was updated just now: its last common state and the file are both older.
        listStep(SETTINGS_FORMAT.steps, 2, settingsStep)
        makeOlder(server)
        await a.state.save('settings', olderSettings((await a.state.read('settings')).synced as Settings))
        expect((await a.sync()).results.settings).toMatchObject({ status: 'done', updated: 1, uploaded: 1 })
        const merged = await a.repository.load()
        expect([merged.providers[0]?.name, merged.rendering.markdown]).toEqual(['Renamed', false])
    })

    it('merges entries written by one', async () => {
        listStep(BACKUP_FILE_FORMAT.steps, 1, ({ words, ...rest }) => ({ ...rest, ...(words ? { vocabulary: words } : {}) }))
        listStep(HISTORY_FORMAT.steps, 0, ({ starred, ...item }) => ({ ...item, favorite: starred }))
        listStep(VOCABULARY_FORMAT.steps, 0, (word) => ({ ...word, reviewCount: 0 }))
        const { server, a } = setup()
        const file = { ...readSample('backup-2')[0], formatVersion: 1 }
        server.put('history.json', { ...file, history: readSample('history-1').map(({ favorite, ...item }) => ({ ...item, schemaVersion: 0, starred: favorite })) })
        server.put('vocabulary.json', { ...file, words: readSample('vocabulary-1').map(({ reviewCount: _count, ...word }) => ({ ...word, schemaVersion: 0 })) })
        await a.collect('apple')
        expect((await a.connect()).results).toMatchObject({ history: { status: 'done', added: 2 }, vocabulary: { status: 'done', added: 1, uploaded: 1 } })
        expect(await a.records()).toEqual(['The bank raised its rates.*', 'bank'])
        expect(await a.words()).toEqual(['apple', 'serendipity'])
        expect(server.json('vocabulary.json')).toMatchObject({ formatVersion: 2, vocabulary: expect.arrayContaining([expect.objectContaining({ schemaVersion: 1, term: 'serendipity' })]) as unknown })
    })

    it.each(['settings', 'vocabulary'] as const)('says that newer %s need an update, and keeps them', async (block) => {
        const { server, a, b } = setup()
        await a.collect('apple')
        await a.connect(only(block))
        const file = server.json(`${block}.json`) as Record<string, object>
        server.put(`${block}.json`, { ...file, [block]: block === 'settings' ? { ...file.settings, schemaVersion: 4 } : (file.vocabulary as object[]).map((word) => ({ ...word, schemaVersion: 2 })) })
        const newer = text(server, `${block}.json`)
        expect((await b.connect(only(block))).results[block]).toMatchObject({ status: 'failed', error: { reason: 'sync-cloud-newer' } })
        expect(text(server, `${block}.json`)).toBe(newer)
    })

    it('keeps the connection, its password and its choices', async () => {
        listStep(SYNC_FORMAT.steps, 0, ({ address, ...rest }) => ({ ...rest, url: address }))
        const { a } = setup()
        await a.connect(only('settings'))
        const { url, ...rest } = a.stored()!
        a.area.data.sync = { ...rest, version: 0, address: url }
        a.restart()
        expect((await a.ask({ version: 1, type: 'sync.status' })).connection).toMatchObject({ url, username: 'user', blocks: only('settings') })
        expect((await a.sync()).results.settings).toMatchObject({ status: 'done' })
        expect(a.stored()).toMatchObject({ version: 1, url, password: 'secret' })
    })
})

describe('settings of two devices', () => {
    const rename = (name: string) => (settings: Settings): Settings => ({ ...settings, providers: settings.providers.map((provider) => ({ ...provider, name })) })
    const enterKey = (apiKey: string) => (settings: Settings): Settings => ({ ...settings, providers: settings.providers.map((provider) => ({ ...provider, apiKey })) })

    it('merges different changes and keeps the keys of each device', async () => {
        const { a, b } = setup()
        await a.connect(); await b.connect()
        await b.change(enterKey('key-b'))
        await a.change(rename('Renamed')); await b.change(limit(500))
        await a.sync(); await b.sync(); await a.sync()
        expect(await a.repository.load()).toMatchObject({ providers: [{ name: 'Renamed', apiKey: 'sk-test-secret' }], history: { maxItems: 500 } })
        expect(await b.repository.load()).toMatchObject({ providers: [{ name: 'Renamed', apiKey: 'key-b' }], history: { maxItems: 500 } })
    })

    it('does not send a key to an address that came from the cloud', async () => {
        const { a, b } = setup()
        await a.connect(); await b.connect()
        await b.change((settings) => ({ ...settings, providers: settings.providers.map((provider) => ({ ...provider, baseUrl: 'https://other.example/v1' })) }))
        await b.sync()
        expect((await a.sync()).results.settings).toMatchObject({ updated: 1, missingKeys: ['Test Provider'] })
        expect((await a.repository.load()).providers[0]).toMatchObject({ baseUrl: 'https://other.example/v1', apiKey: '' })
    })

    it.each(['local', 'cloud'] as const)('changes neither side until a conflict is decided (%s)', async (prefer) => {
        const { server, a, b } = setup()
        await a.connect(); await b.connect()
        await a.change(limit(500)); await a.sync()
        await b.change(limit(200)); await b.change(rename('Renamed'))
        server.requests.length = 0
        const state = await b.sync()
        expect(state.results.settings).toEqual({ status: 'conflict', parts: ['history'], first: false })
        expect(server.take('PUT')).toEqual([])
        expect((await b.repository.load()).history.maxItems).toBe(200)
        expect((await b.sync(prefer)).results.settings).toMatchObject({ status: 'done' })
        await a.sync()
        const expected = { history: { maxItems: prefer === 'local' ? 200 : 500 }, providers: [{ name: 'Renamed' }] }
        expect(await a.repository.load()).toMatchObject(expected)
        expect(await b.repository.load()).toMatchObject(expected)
    })

    it('asks which settings to use when two configured devices meet, and before a reset reaches the others', async () => {
        const { a, b } = setup(TEST_SETTINGS, settingsSchema.parse({ ...TEST_SETTINGS, history: { ...TEST_SETTINGS.history, maxItems: 200 } }))
        await a.connect()
        expect((await b.connect()).results.settings).toEqual({ status: 'conflict', parts: ['history'], first: true })
        await b.sync('cloud')
        expect((await b.repository.load()).history.maxItems).toBe(TEST_SETTINGS.history.maxItems)
        expect((await b.repository.load()).providers[0]?.apiKey).toBe('sk-test-secret')

        await b.repository.reset()
        expect((await b.sync()).results.settings).toMatchObject({ status: 'conflict', first: false })
        await a.sync()
        expect((await a.repository.load()).providers).toHaveLength(1)
        expect((await b.sync('cloud')).results.settings).toMatchObject({ updated: 1, missingKeys: ['Test Provider'] })
        expect((await b.repository.load()).providers).toHaveLength(1)
    })

    it('includes a change made here while the merged settings are being saved', async () => {
        const { a, b } = setup()
        await a.connect(); await b.connect()
        await a.change(rename('Renamed')); await a.sync()
        const save = b.repository.save.bind(b.repository)
        vi.spyOn(b.repository, 'save').mockImplementationOnce(async (settings) => {
            await b.change(limit(500))
            await save(settings)
        })
        await b.sync(); await a.sync()
        for (const device of [a, b]) expect(await device.repository.load()).toMatchObject({ providers: [{ name: 'Renamed' }], history: { maxItems: 500 } })
    })
})

describe('automatic runs', () => {
    /** Bodies the server sent, by file. */
    const downloads = (server: MemoryWebdav) => {
        const sent: string[] = [], handle = server.handle.bind(server)
        server.handle = async (request) => {
            const reply = await handle(request)
            if (request.method === 'GET' && reply.status === 200) sent.push(request.path.slice(FOLDER.length))
            return reply
        }
        return { take: () => sent.splice(0) }
    }
    const refuse = (server: MemoryWebdav, status: number): void => { server.before = () => ({ status }) }

    it('downloads nothing while neither side changed, and still notices every change', async () => {
        const { server, a, b } = setup(TEST_SETTINGS, TEST_SETTINGS)
        await a.collect('apple'); await a.translate('hello'); await a.translate('bye')
        await a.connect(); await b.connect(); await a.sync()
        const sent = downloads(server)
        server.requests.length = 0
        const states = [a, b].map(async (device) => {
            await device.alarm()
            expect(device.stored()?.results).toEqual(Object.fromEntries(Object.keys(ALL_BLOCKS).map((block) => [block, { status: 'done', added: 0, updated: 0, removed: 0, uploaded: 0, overflow: 0 }])))
        })
        await Promise.all(states)
        expect(sent.take()).toEqual([])
        expect(server.take('PUT')).toEqual([])
        await a.sync()
        expect(sent.take()).toEqual(['settings.json', 'vocabulary.json', 'history.json'])

        const changes: [() => Promise<unknown>, string][] = [
            [() => a.collect('pear'), 'vocabulary.json'], [() => a.vocabulary.touch('pear', 'en'), 'vocabulary.json'], [() => a.forget('apple'), 'vocabulary.json'],
            [() => a.star('hello'), 'history.json'], [() => a.star('hello', false), 'history.json'], [() => a.remove('bye'), 'history.json'],
            [() => a.change((settings) => ({ ...settings, vocabulary: { ...settings.vocabulary, autoCollect: !settings.vocabulary.autoCollect } })), 'settings.json'],
        ]
        for (const [change, file] of changes) {
            await change()
            await a.alarm()
            expect(sent.take()).toEqual([file])
            expect(server.take('PUT')).toEqual([FOLDER + file])
            // Its own upload is known already, and the other device fetches just that file.
            await a.alarm()
            expect(sent.take()).toEqual([])
            await b.alarm()
            expect(sent.take()).toEqual([file])
            expect(server.take('PUT')).toEqual([])
        }
        expect(await b.words()).toEqual(['pear'])
        expect((await b.word('pear'))?.reviewCount).toBe(1)
        expect(await b.records()).toEqual(['hello'])
        expect((await b.repository.load()).vocabulary.autoCollect).toBe(!TEST_SETTINGS.vocabulary.autoCollect)
    })

    it.each([['weak', []], ['weakened', []], ['suffixed', ['vocabulary.json']], ['none', ['vocabulary.json']], ['refused', ['vocabulary.json']]] as const)('works with other ETags (%s)', async (etags, downloaded) => {
        const { server, a, b } = setup()
        server.etags = etags
        await a.collect('apple')
        await a.connect(only('vocabulary')); await b.connect(only('vocabulary'))
        await a.collect('pear')
        await a.alarm(); await b.alarm()
        expect(await b.words()).toEqual(['apple', 'pear'])
        const sent = downloads(server)
        server.requests.length = 0
        await b.alarm()
        expect(sent.take()).toEqual(downloaded)
        expect(server.take('PUT')).toEqual([])
    })

    it('looks once more when an upload was not answered with an ETag', async () => {
        const { server, a } = setup()
        server.putEtags = false
        await a.collect('apple')
        await a.connect(only('vocabulary'))
        const sent = downloads(server)
        await a.alarm(); await a.alarm()
        expect(sent.take()).toEqual(['vocabulary.json'])
    })

    it('fetches history again once more of it fits', async () => {
        const { server, a, b } = setup()
        for (let index = 0; index <= 100; index++) await a.translate(`text ${index}`)
        await a.connect(only('history'))
        await b.change(limit(100))
        await b.connect(only('history'))
        const sent = downloads(server)
        await b.alarm()
        expect(sent.take()).toEqual([])
        await b.change(limit(200))
        await b.alarm()
        expect(sent.take()).toEqual(['history.json'])
        expect(b.stored()?.results.history).toMatchObject({ added: 1 })
    })

    it('still says how many words do not fit when nothing changed', async () => {
        const { server, clock, a } = setup()
        const small = syncDevice(server, clock, undefined, { history: 100, vocabulary: 2 })
        await a.collect('apple'); await a.collect('pear'); await small.collect('fig')
        await a.connect(only('vocabulary')); await small.connect(only('vocabulary'))
        const sent = downloads(server)
        await small.alarm()
        expect(sent.take()).toEqual([])
        expect(small.stored()?.results.vocabulary).toMatchObject({ status: 'done', added: 0, overflow: 1 })
    })

    it('plans the next run before it starts, and does not lose a change made meanwhile', async () => {
        const { server, a } = setup()
        await a.connect()
        expect([...a.planned]).toEqual([['sync', 30]])
        a.planned.set('sync', 1)
        const during: [string, number][][] = []
        beforeOnce(server, ({ method }) => method === 'GET', () => {
            during.push([...a.planned])
            // What the worker does when a word is collected now.
            a.planned.set('sync', 1)
        })
        await a.alarm()
        expect(during).toEqual([[['sync', 30]]])
        expect([...a.planned]).toEqual([['sync', 1]])
        await a.sync()
        expect([...a.planned]).toEqual([['sync', 30]])
    })

    it('waits longer after every refusal, up to a day, and is back to normal after a success', async () => {
        const { server, a } = setup()
        await a.connect()
        refuse(server, 401)
        await a.alarm()
        const waits = [...a.planned]
        for (let attempt = 0; attempt < 7; attempt++) {
            await a.alarm('sync-retry')
            waits.push(...a.planned)
        }
        expect(waits).toEqual([30, 60, 120, 240, 480, 960, 1440, 1440].map((minutes) => ['sync-retry', minutes]))
        server.before = undefined
        await a.alarm('sync-retry')
        expect([...a.planned]).toEqual([['sync', 30]])
        expect(a.stored()).not.toHaveProperty('failures')
        refuse(server, 503)
        expect((await a.sync()).error).toMatchObject({ reason: 'sync-server' })
        expect([...a.planned]).toEqual([['sync-retry', 30]])
    })

    it('keeps the normal pace while the server cannot be reached', async () => {
        const { server, a } = setup()
        await a.connect()
        server.before = () => { throw new TypeError('Failed to fetch') }
        for (let attempt = 0; attempt < 3; attempt++) await a.alarm()
        expect(a.stored()?.error).toMatchObject({ reason: 'sync-offline' })
        expect([...a.planned]).toEqual([['sync', 30]])
    })

    it('tries again soon after being offline, but still remembers the refusals before', async () => {
        const { server, a } = setup()
        await a.connect()
        refuse(server, 401)
        await a.alarm(); await a.alarm('sync-retry'); await a.alarm('sync-retry')
        expect([...a.planned]).toEqual([['sync-retry', 120]])
        server.before = () => { throw new TypeError('Failed to fetch') }
        await a.alarm('sync-retry')
        expect([...a.planned]).toEqual([['sync', 30]])
        refuse(server, 401)
        await a.alarm()
        expect([...a.planned]).toEqual([['sync-retry', 240]])
    })

    it('remembers since when something fails, and that one kind of data fails does not hold up the others', async () => {
        const { server, a } = setup()
        await a.collect('apple'); await a.translate('hello')
        await a.connect()
        const { syncedAt } = a.stored()!
        server.before = (request) => putOf('history.json')(request) ? { status: 507 } : undefined
        await a.translate('bye'); await a.collect('pear')
        await a.alarm()
        const { failingSince } = a.stored()!
        expect(failingSince).toBeGreaterThan(syncedAt!)
        await a.alarm()
        expect(a.stored()).toMatchObject({ syncedAt, failingSince, results: { vocabulary: { status: 'done' }, history: { status: 'failed', error: { reason: 'sync-full' } } } })
        expect([...a.planned]).toEqual([['sync', 30]])
        expect(server.json('vocabulary.json')).toMatchObject({ vocabulary: [{ term: 'pear' }, { term: 'apple' }] })
        server.before = undefined
        await a.alarm()
        expect(a.stored()).not.toHaveProperty('failingSince')
        expect(a.stored()?.syncedAt).toBeGreaterThan(syncedAt!)
    })

    it('goes on with the other data while the settings wait for a decision', async () => {
        const { server, a, b } = setup(TEST_SETTINGS, TEST_SETTINGS)
        await a.connect(); await b.connect()
        await a.change(limit(500)); await b.change(limit(200)); await b.collect('pear')
        await a.alarm(); await b.alarm()
        expect(b.stored()?.results).toMatchObject({ settings: { status: 'conflict' }, vocabulary: { status: 'done', uploaded: 1 } })
        expect(b.stored()).not.toHaveProperty('failingSince')
        expect([...b.planned]).toEqual([['sync', 30]])
        await b.alarm()
        expect(b.stored()?.results.settings?.status).toBe('conflict')
        expect(server.json('settings.json')).toMatchObject({ settings: { history: { maxItems: 500 } } })
        await b.sync('local')
        await a.alarm()
        expect((await a.repository.load()).history.maxItems).toBe(200)
    })

    it('does nothing without a connection or a kind of data, and plans nothing after disconnecting', async () => {
        const { server, a } = setup()
        await a.connect()
        const { syncedAt } = a.stored()!
        await a.ask({ version: 1, type: 'sync.blocks', payload: { settings: false, vocabulary: false, history: false } })
        server.requests.length = 0
        await a.alarm()
        expect(a.stored()?.syncedAt).toBe(syncedAt)
        expect([...a.planned]).toEqual([['sync', 30]])
        await a.ask({ version: 1, type: 'sync.disconnect' })
        expect(a.planned.size).toBe(0)
        a.planned.set('sync', 1)
        await a.alarm()
        expect(a.planned.size).toBe(0)
        expect(a.stored()).toBeUndefined()
        expect(server.requests).toEqual([])
    })

    it('leaves the plan alone when a changed connection does not work', async () => {
        const { server, a } = setup()
        await a.connect()
        expect(a.notify.log).not.toHaveBeenCalled()
        refuse(server, 401)
        await a.alarm()
        // Nobody is watching an automatic run, so it leaves a record.
        expect(a.notify.log).toHaveBeenCalledOnce()
        expect(a.notify.log.mock.lastCall?.[0]).toMatchObject({ event: 'sync.failed', detail: 'settings', error: { reason: 'sync-auth' } })
        await expect(a.connect(ALL_BLOCKS, { password: 'wrong' })).rejects.toMatchObject({ reason: 'sync-auth' })
        expect([...a.planned]).toEqual([['sync-retry', 30]])
        server.before = undefined
        await a.connect()
        expect([...a.planned]).toEqual([['sync', 30]])
        expect(a.stored()).not.toHaveProperty('failures')
    })
})

describe('changing and ending a connection', () => {
    it('forgets what it knew about a block that is turned off', async () => {
        const { server, a } = setup()
        await a.collect('apple')
        await a.connect()
        const state = await a.ask({ version: 1, type: 'sync.blocks', payload: only('settings') })
        expect(Object.keys(state.results)).toEqual(['settings'])
        await a.forget('apple')
        server.requests.length = 0
        await a.sync()
        expect(server.take('GET')).toEqual([`${FOLDER}settings.json`])
        // Not recorded while it was off, so the word comes back from the cloud.
        await a.ask({ version: 1, type: 'sync.blocks', payload: ALL_BLOCKS })
        await a.sync()
        expect(await a.words()).toEqual(['apple'])
    })

    it('deletes nothing here because of another place', async () => {
        const { server, a, b } = setup()
        await a.collect('apple')
        await a.connect(); await b.connect()
        await b.forget('apple'); await b.sync()
        const old = server.credentials
        server.credentials = 'second:secret'
        await a.connect(ALL_BLOCKS, { username: 'second' })
        expect(await a.words()).toEqual(['apple'])
        server.credentials = old
    })

    it('leaves the files and the local data when it is disconnected', async () => {
        const { server, a } = setup()
        await a.collect('apple')
        await a.connect()
        const files = [...server.files.keys()]
        expect(await a.ask({ version: 1, type: 'sync.disconnect' })).toEqual({ running: false, results: {} })
        expect(a.stored()).toBeUndefined()
        expect([...server.files.keys()]).toEqual(files)
        expect(await a.words()).toEqual(['apple'])
        server.requests.length = 0
        expect(await a.sync()).toEqual({ running: false, results: {} })
        await a.forget('apple')
        expect(await a.words()).toEqual([])
        expect(server.requests).toEqual([])
        // Connecting again starts like the first time.
        await a.connect()
        expect(await a.words()).toEqual(['apple'])
    })

    it('reports local data that cannot be read without touching the cloud', async () => {
        const { server, a } = setup()
        await a.connect()
        a.area.data.settings = { schemaVersion: 99 }
        server.requests.length = 0
        const state = await a.sync()
        expect(state.results).toMatchObject({ settings: { status: 'failed', error: { reason: 'sync-local' } }, vocabulary: { status: 'done' } })
        expect(server.take('PUT')).toEqual([])
    })
})
