import { describe, expect, it } from 'vitest'
import { storedSyncSchema, SYNC_BLOCKS, syncRequestSchema, syncResponseSchema } from './sync'

const blocks = { settings: true, vocabulary: true, history: false }
const connection = { url: 'https://cloud.example/dav', username: 'user', blocks }

describe('sync contract', () => {
    it('accepts its requests and nothing beside them', () => {
        for (const request of [{ type: 'sync.status' }, { type: 'sync.connect', payload: connection }, { type: 'sync.connect', payload: { ...connection, password: '' } },
            { type: 'sync.blocks', payload: blocks }, { type: 'sync.run' }, { type: 'sync.run', prefer: 'cloud' }, { type: 'sync.disconnect' },
            { type: 'sync.keys', payload: { on: false } }, { type: 'sync.keys', payload: { on: true, passphrase: '12345678', replace: false } }]) {
            expect(syncRequestSchema.safeParse({ version: 1, ...request }).success).toBe(true)
        }
        for (const request of [{ type: 'sync.run', prefer: 'both' }, { type: 'sync.status', url: 'x' }, { type: 'sync.connect', payload: { ...connection, url: '' } }, { type: 'sync.blocks', payload: { settings: true } },
            { type: 'sync.keys', payload: { on: false, passphrase: '12345678' } }, { type: 'sync.keys', payload: { on: true, passphrase: '1234567', replace: false } }]) {
            expect(syncRequestSchema.safeParse({ version: 1, ...request }).success).toBe(false)
        }
        expect(Object.keys(blocks)).toEqual([...SYNC_BLOCKS])
    })

    it('has no place for the password or a passphrase in a reply', () => {
        const reply = (extra: object) => ({ version: 1, type: 'sync.state', payload: { connection: { ...connection, keys: true, ...extra }, running: false, results: {} } })
        expect(syncResponseSchema.safeParse(reply({})).success).toBe(true)
        for (const extra of [{ password: 'secret' }, { passphrase: 'secret' }]) expect(syncResponseSchema.safeParse(reply(extra)).success).toBe(false)
    })

    it('reads a stored connection with its last outcome', () => {
        const stored = { version: 1, ...connection, password: 'secret', syncedAt: 5, failures: 2, failingSince: 6, results: {
            settings: { status: 'conflict', parts: ['history'], first: false },
            vocabulary: { status: 'done', added: 1, updated: 0, removed: 0, uploaded: 2, overflow: 0 },
            history: { status: 'failed', error: { code: 'STORAGE_FAILED', message: 'x', retryable: true, reason: 'sync-local' } },
        } }
        expect(storedSyncSchema.parse(stored)).toEqual(stored)
        expect(storedSyncSchema.safeParse({ ...stored, password: undefined }).success).toBe(false)
    })
})
