import type { ContextualLookupRange, ContextualLookupUiOptions, LookupTicket, QuickLookupView } from './contextual-lookup-ui-api'

export const quickSourceDisplay = (text: string): string => text.replace(/\r\n?/g, '\n')

/** Display offsets only. The captured Root owns all business normalization. */
export function quickLookupFromDisplay(text: string, displayed: string, start: number, end: number,
    normalize: (start: number, end: number) => ContextualLookupRange | undefined): ContextualLookupRange | undefined {
    if (text.length > 40_000 || displayed !== quickSourceDisplay(text) || !Number.isInteger(start)
        || !Number.isInteger(end) || start < 0 || start >= end || end > displayed.length) return
    let raw = 0, shown = 0, rawStart = 0
    while (shown < end) {
        if (shown === start) rawStart = raw
        raw += text[raw] === '\r' && text[raw + 1] === '\n' ? 2 : 1
        shown += 1
    }
    return normalize(rawStart, raw)
}

export function readQuickDisplayLookup(field: HTMLTextAreaElement, view: QuickLookupView): ContextualLookupRange | undefined {
    return field.isConnected && !view.blocked && view.canQuery
        ? quickLookupFromDisplay(view.text, field.value, field.selectionStart, field.selectionEnd, view.normalizeRange) : undefined
}

/** Keep the immutable Root ticket and the real field snapshot together at the deadline. */
export function captureDisplayLookup(field: HTMLTextAreaElement, options: ContextualLookupUiOptions): LookupTicket | undefined {
    if (options.mode === 'result') return
    if (options.mode === 'panel') return options.automatic?.capture(field)
    const range = readQuickDisplayLookup(field, options.view), value = field.value
    const start = field.selectionStart, end = field.selectionEnd
    const ticket = range && options.automatic?.capture(range)
    if (!ticket) return
    const current = (): boolean => field.isConnected && field.value === value && field.selectionStart === start && field.selectionEnd === end
        && ticket.current()
    return { key: ticket.key, current, submit: () => current() && ticket.submit() }
}
