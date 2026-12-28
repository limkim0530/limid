import * as z from 'zod/mini'
import { renderingSettingsSchema, speechSettingsSchema } from './feature-settings'
import { translationSettingsSchema } from './language'
import { MAX_ACTIONS } from './actions'

const actionSummarySchema = z.object({ id: z.string().check(z.minLength(1), z.maxLength(64)), name: z.string().check(z.minLength(1), z.maxLength(100)) })

export const settingsProjectionV1Schema = z.object({
    version: z.literal(1),
    revision: z.int().check(z.nonnegative()),
    /** The default provider and model in effect for the current page. */
    hasDefaultProvider: z.boolean(),
    defaultProviderName: z.optional(z.string().check(z.maxLength(100))),
    defaultProviderId: z.optional(z.string().check(z.maxLength(64))),
    defaultModelId: z.optional(z.string().check(z.maxLength(200))),
    translation: translationSettingsSchema,
    speech: speechSettingsSchema,
    rendering: renderingSettingsSchema,
    /** Only the current page's effective action; never the site preference list. */
    pageAction: z.optional(actionSummarySchema),
    /** Present when a site preference names the model above; `missing` when that target was deleted. */
    pageModel: z.optional(z.enum(['set', 'missing'])),
    actions: z.array(actionSummarySchema).check(z.maxLength(MAX_ACTIONS)),
})

export type SettingsProjectionV1 = z.infer<typeof settingsProjectionV1Schema>
