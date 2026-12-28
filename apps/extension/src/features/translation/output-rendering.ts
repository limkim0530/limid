import type { OutputRenderingFormat } from '@limid/contracts'

/** Only inherited results follow the current global display preference. */
export function isMarkdownOutput(format: OutputRenderingFormat, globalMarkdown: boolean): boolean {
    switch (format) {
        case 'text': return false
        case 'markdown': return true
        case 'inherit': return globalMarkdown
    }
}
