import * as z from 'zod/mini'
import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, MAX_TRANSLATION_TEXT_LENGTH } from './translation-port'

/**
 * Worker -> Content Kernel one-shot messages. The kernel only imports the types; the worker
 * validates replies with zod. Messages never carry URLs, keys or settings; replies only
 * carry the selection text or a boolean. `site-policy.refresh` tells the kernel to ask the
 * worker again whether its page is enabled; the rule list itself is never sent.
 */
export const KERNEL_MESSAGE_VERSION = 1 as const

export const kernelRequestV1Schema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('selection.get') }),
    z.object({ version: z.literal(1), type: z.literal('quick-ui.open') }),
    z.strictObject({ version: z.literal(1), type: z.literal('quick-ui.open-focused') }),
    z.object({ version: z.literal(1), type: z.literal('site-policy.refresh') }),
    z.strictObject({ version: z.literal(1), type: z.literal('site-context.refresh') }),
])

export type KernelRequestV1 = z.infer<typeof kernelRequestV1Schema>

/** Why the kernel did not open the Quick UI on request. */
export const QUICK_UI_NOT_OPENED_REASONS = ['no-selection', 'disabled'] as const
export type QuickUiNotOpenedReason = (typeof QUICK_UI_NOT_OPENED_REASONS)[number]

export const kernelResponseV1Schema = z.discriminatedUnion('type', [
    z.object({
        version: z.literal(1),
        type: z.literal('selection'),
        payload: z.object({
            text: z.optional(z.string().check(
                z.minLength(1),
                z.maxLength(MAX_TRANSLATION_TEXT_LENGTH),
                z.refine((text) => countCodePoints(text) <= MAX_TRANSLATION_TEXT_CODE_POINTS, 'Selection exceeds the length limit'),
            )),
            truncated: z.boolean(),
        }),
    }),
    z.object({
        version: z.literal(1),
        type: z.literal('quick-ui.opened'),
        payload: z.object({ opened: z.boolean(), reason: z.optional(z.enum(QUICK_UI_NOT_OPENED_REASONS)) }),
    }),
    z.object({ version: z.literal(1), type: z.literal('site-policy.refreshed') }),
])

export type KernelResponseV1 = z.infer<typeof kernelResponseV1Schema>
export type KernelSelectionResponseV1 = Extract<KernelResponseV1, { type: 'selection' }>
export type KernelQuickUiOpenedResponseV1 = Extract<KernelResponseV1, { type: 'quick-ui.opened' }>
