const MAX_SOURCE_UNITS = 40_000

export interface QuickDisplaySelection { start: number; end: number; direction: 'forward' | 'backward' | 'none' }
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Chrome readonly controls do not move their caret for these keys. This local adapter changes selection only. */
export function quickDisplayKeySelection(text: string, selection: QuickDisplaySelection, key: string, shift: boolean, command: boolean): QuickDisplaySelection | undefined {
    const { start, end, direction } = selection
    if (text.length > MAX_SOURCE_UNITS || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end > text.length) return undefined
    if (command && key.toLowerCase() === 'a') return { start: 0, end: text.length, direction: 'forward' }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key) || command && (key === 'ArrowLeft' || key === 'ArrowRight')) return undefined
    const anchor = direction === 'backward' ? end : start
    const focus = direction === 'backward' ? start : end
    let next: number
    if (!shift && start !== end && (key === 'ArrowLeft' || key === 'ArrowRight')) next = key === 'ArrowLeft' ? start : end
    else if (key === 'Home') next = command || focus === 0 ? 0 : text.lastIndexOf('\n', focus - 1) + 1
    else if (key === 'End') { const newline = text.indexOf('\n', focus); next = command || newline === -1 ? text.length : newline }
    else if (key === 'ArrowLeft') {
        next = 0
        for (const segment of graphemes.segment(text)) { if (segment.index >= focus) break; next = segment.index }
    } else {
        next = text.length
        for (const segment of graphemes.segment(text)) { const boundary = segment.index + segment.segment.length; if (boundary > focus) { next = boundary; break } }
    }
    return shift ? { start: Math.min(anchor, next), end: Math.max(anchor, next), direction: next < anchor ? 'backward' : 'forward' }
        : { start: next, end: next, direction: 'none' }
}
