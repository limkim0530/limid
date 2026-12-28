import * as z from 'zod/mini'
import { quickCardPositionSchema } from './quick-card'
import { workbenchSnapshotSchema } from './workbench'

/**
 * One-shot request/response messages (chrome.runtime.sendMessage) used by the
 * Content Kernel for things that are not a translation stream:
 *
 * - reading the redacted settings projection,
 * - asking the worker to open the Options page,
 * - asking for the page policy: whether the sender's page is enabled, which theme and which interface
 *   language to use, whether selections inside text controls count, whether selecting text translates it
 *   at once, and the card preferences, including the remembered card position. The request carries no
 *   full URL: the worker fixes the origin from `sender.url` and may accept a bounded pathname hint after
 *   SPA navigation. Only our content scripts get the page policy. The rule list never reaches a page.
 * - reporting where the user dragged the selection card; answered for web-page
 *   content scripts only.
 *
 * - area recognition: the side panel starts a capture for its own window; the
 *   extension's own overlay page claims the frozen image once and hands
 *   recognized text to the workbench of its tab's window.
 *
 * This is deliberately a closed union, not a generic RPC layer.
 */
export const runtimeRequestV1Schema = z.discriminatedUnion('type', [
    z.object({ version: z.literal(1), type: z.literal('settings.projection.get'), payload: z.optional(z.object({ path: z.optional(z.string().check(z.maxLength(4096))) })) }),
    z.object({ version: z.literal(1), type: z.literal('options.open') }),
    z.object({ version: z.literal(1), type: z.literal('site-policy.get'), payload: z.optional(z.object({ path: z.optional(z.string().check(z.maxLength(4096))) })) }),
    z.object({ version: z.literal(1), type: z.literal('quick-card.position.set'), payload: quickCardPositionSchema }),
    z.object({ version: z.literal(1), type: z.literal('region-capture.start'), payload: z.object({ windowId: z.int().check(z.nonnegative()) }) }),
    z.object({ version: z.literal(1), type: z.literal('region-capture.claim'), payload: z.object({ session: z.string().check(z.minLength(1), z.maxLength(64)) }) }),
    // `openPanel` is false when the side panel started the capture: it is open already and no user gesture remains.
    z.object({ version: z.literal(1), type: z.literal('region-capture.handoff'), payload: z.object({ snapshot: workbenchSnapshotSchema, openPanel: z.boolean() }) }),
])

export type RuntimeRequestV1 = z.infer<typeof runtimeRequestV1Schema>

export * from './runtime-response'
