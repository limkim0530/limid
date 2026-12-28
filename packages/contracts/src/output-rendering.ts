import * as z from 'zod/mini'

/** Display intent belongs to the action and to each result it produces. */
export const OUTPUT_RENDERING_FORMATS = ['inherit', 'text', 'markdown'] as const
export const outputRenderingFormatSchema = z.enum(OUTPUT_RENDERING_FORMATS)
export type OutputRenderingFormat = z.infer<typeof outputRenderingFormatSchema>
