import * as z from 'zod/mini'
import { MIN_PASSPHRASE_LENGTH } from './backup-limits'
import { publicErrorSchema } from './errors'

/**
 * Sync over WebDAV. The connection lives in `storage.local` under its own key,
 * written only by the worker: it is not part of a backup, and resetting the
 * settings leaves it alone. The password never goes back to a page.
 */
export const SYNC_STORAGE_KEY = 'sync' as const
export const SYNC_BLOCKS = ['settings', 'vocabulary', 'history'] as const
export type SyncBlock = (typeof SYNC_BLOCKS)[number]

const time = z.int().check(z.nonnegative())
const count = z.int().check(z.nonnegative())
const url = z.string().check(z.minLength(1), z.maxLength(2048))
const username = z.string().check(z.maxLength(200))
const password = z.string().check(z.maxLength(1000))
const blocks = z.object({ settings: z.boolean(), vocabulary: z.boolean(), history: z.boolean() })
export type SyncBlocks = z.infer<typeof blocks>

const blockResultSchema = z.discriminatedUnion('status', [
    z.object({
        status: z.literal('done'),
        /** Changes on this device; for the settings 0 or 1. */
        added: count, updated: count, removed: count,
        /** Changes sent to the cloud, deletions included. */
        uploaded: count,
        /** Entries this device has no room for. */
        overflow: count,
        /** Providers whose key has to be entered on this device. */
        missingKeys: z.optional(z.array(z.string())),
        /** The settings file holds encrypted API keys this device does not use, or can no longer open. */
        keys: z.optional(z.enum(['available', 'locked'])),
    }),
    /** Both sides changed these parts of the settings; `first` when there is no common earlier state and one side replaces the other. */
    z.object({ status: z.literal('conflict'), parts: z.array(z.string()), first: z.boolean() }),
    z.object({ status: z.literal('failed'), error: publicErrorSchema }),
])
export type SyncBlockResult = z.infer<typeof blockResultSchema>

const outcome = {
    /** Last time every selected block was in sync. */
    syncedAt: z.optional(time),
    results: z.object({ settings: z.optional(blockResultSchema), vocabulary: z.optional(blockResultSchema), history: z.optional(blockResultSchema) }),
    /** Stopped the whole run, e.g. no connection. */
    error: z.optional(publicErrorSchema),
}

export const storedSyncSchema = z.object({
    version: z.literal(1), url, username, password, blocks, ...outcome,
    /** Whether this device syncs its API keys. */
    keys: z.optional(z.boolean()),
    /** Runs the server refused in a row; they lengthen the wait. */
    failures: z.optional(count),
    /** First failed run, or block, since the last one without. */
    failingSince: z.optional(time),
})
export type StoredSync = z.infer<typeof storedSyncSchema>

export const syncRequestSchema = z.discriminatedUnion('type', [
    z.strictObject({ version: z.literal(1), type: z.literal('sync.status') }),
    /** Checks the server, saves the connection and runs the first sync. Without a password the saved one is used, for the same address and user only. */
    z.strictObject({ version: z.literal(1), type: z.literal('sync.connect'), payload: z.strictObject({ url, username, password: z.optional(password), blocks }) }),
    z.strictObject({ version: z.literal(1), type: z.literal('sync.blocks'), payload: blocks }),
    /** `prefer` answers a conflict in the settings. */
    z.strictObject({ version: z.literal(1), type: z.literal('sync.run'), prefer: z.optional(z.enum(['local', 'cloud'])) }),
    /** The passphrase opens the keys in the cloud, or encrypts those of this device when there are none or they are to be replaced. */
    z.strictObject({ version: z.literal(1), type: z.literal('sync.keys'), payload: z.discriminatedUnion('on', [
        z.strictObject({ on: z.literal(false) }),
        z.strictObject({ on: z.literal(true), passphrase: z.string().check(z.minLength(MIN_PASSPHRASE_LENGTH), z.maxLength(1000)), replace: z.boolean() }),
    ]) }),
    z.strictObject({ version: z.literal(1), type: z.literal('sync.disconnect') }),
])
export type SyncRequest = z.infer<typeof syncRequestSchema>

export const syncStateSchema = z.strictObject({
    connection: z.optional(z.strictObject({ url, username, blocks, keys: z.boolean() })),
    running: z.boolean(),
    ...outcome,
})
export type SyncState = z.infer<typeof syncStateSchema>

export const syncResponseSchema = z.discriminatedUnion('type', [
    z.strictObject({ version: z.literal(1), type: z.literal('sync.state'), payload: syncStateSchema }),
    z.strictObject({ version: z.literal(1), type: z.literal('error'), payload: z.strictObject({ error: publicErrorSchema }) }),
])
export type SyncResponse = z.infer<typeof syncResponseSchema>
