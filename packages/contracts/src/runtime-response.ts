import * as z from 'zod/mini'
import { publicErrorSchema } from './errors'
import { appearancePreferencesSchema, LOCALES, QUICK_CARD_LAYOUTS, QUICK_CARD_PLACEMENTS, RECOGNITION_LANGUAGES, recognitionModelViewSchema, THEMES } from './feature-settings'
import { quickCardPositionSchema } from './quick-card'
import { settingsProjectionV1Schema } from './settings-projection'

/** Data URL characters of one frozen capture: comfortably below Chrome's 64 MiB message limit. */
export const MAX_REGION_IMAGE_LENGTH = 48 * 1024 * 1024

export const runtimeResponseV1Schema = z.discriminatedUnion('type', [
    z.object({
        version: z.literal(1),
        type: z.literal('site-policy'),
        payload: z.object({
            enabled: z.boolean(), theme: z.enum(THEMES), locale: z.enum(LOCALES), inputControls: z.boolean(),
            appearance: appearancePreferencesSchema,
            autoOpen: z.boolean(),
            /** Mark saved words in the page text. */
            highlight: z.boolean(),
            card: z.object({ layout: z.enum(QUICK_CARD_LAYOUTS), startPinned: z.boolean(), placement: z.enum(QUICK_CARD_PLACEMENTS), position: z.optional(quickCardPositionSchema) }),
        }),
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('settings.projection'),
        payload: settingsProjectionV1Schema,
    }),
    z.object({ version: z.literal(1), type: z.literal('ok') }),
    z.object({
        version: z.literal(1),
        type: z.literal('region-capture.session'),
        payload: z.object({
            mode: z.enum(['card', 'workbench']),
            /** The frozen visible area as a JPEG data URL, several times faster to encode than PNG; handed out once. */
            image: z.string().check(z.startsWith('data:image/jpeg;base64,'), z.maxLength(MAX_REGION_IMAGE_LENGTH)),
            /** The right-clicked image in CSS pixels of the frozen viewport; the overlay turns it into a box. */
            imageRect: z.optional(z.object({
                x: z.number(), y: z.number(),
                width: z.number().check(z.positive()), height: z.number().check(z.positive()),
                viewportWidth: z.number().check(z.positive()), viewportHeight: z.number().check(z.positive()),
            })),
            /** Global look of the overlay; site overrides do not apply to an explicit capture. */
            theme: z.enum(THEMES), locale: z.enum(LOCALES), appearance: appearancePreferencesSchema,
            /** How to recognize: this device in `language`, or the model with `useModel`. */
            ocr: z.object({
                language: z.enum(RECOGNITION_LANGUAGES),
                model: z.optional(recognitionModelViewSchema), useModel: z.optional(z.literal(true)),
            }),
        }),
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('error'),
        payload: z.object({ error: publicErrorSchema }),
    }),
])

export type RuntimeResponseV1 = z.infer<typeof runtimeResponseV1Schema>
