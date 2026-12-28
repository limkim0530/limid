import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'
import { remoteCatalogSnapshotSchema } from './model-capabilities'
import { settingsSchema } from './settings-schema'

export const managementRequestSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('management.settings.get') }),
    z.object({ version: z.literal(1), type: z.literal('management.settings.save'), payload: settingsSchema }),
    /** Removes the stored settings key so the next load yields the defaults. Options page only. */
    z.object({ version: z.literal(1), type: z.literal('management.settings.reset') }),
    /** Remote capability catalog cache. Options page only; the worker validates and owns the write. */
    z.object({ version: z.literal(1), type: z.literal('management.catalog.get') }),
    z.object({ version: z.literal(1), type: z.literal('management.catalog.save'), payload: remoteCatalogSnapshotSchema }),
    z.object({ version: z.literal(1), type: z.literal('management.catalog.clear') }),
])

export const managementResponseSchema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('management.settings'), payload: settingsSchema }),
    z.object({ version: z.literal(1), type: z.literal('management.conflict') }),
    /** `payload` is absent when no remote catalog is stored. */
    z.object({ version: z.literal(1), type: z.literal('management.catalog'), payload: z.optional(remoteCatalogSnapshotSchema) }),
    z.object({ version: z.literal(1), type: z.literal('error'), payload: z.object({ error: publicErrorSchema }) }),
])

export type ManagementRequest = z.infer<typeof managementRequestSchema>
export type ManagementResponse = z.infer<typeof managementResponseSchema>

export class SettingsConflictError extends Error {
    constructor() {
        super('Settings changed in another page. Load the latest settings before saving again.')
        this.name = 'SettingsConflictError'
    }
}
