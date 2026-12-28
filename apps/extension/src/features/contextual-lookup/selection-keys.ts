const selectionKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

export interface SelectionKeyPress { key: string; command: boolean; before: string | undefined }

/** Alt alone never selects text; with Shift it selects by word on macOS. */
export function startsKeySelection(event: KeyboardEvent): boolean {
    return event.isTrusted && (!event.altKey || event.shiftKey) && selectionKeys.has(event.key)
}

/**
 * What a key release means for the press in progress. macOS reports no release for a key pressed with Command, so
 * the release of Command itself completes it, and Shift going up first leaves it held.
 */
export function selectionKeyRelease(press: SelectionKeyPress | undefined, event: KeyboardEvent): 'complete' | 'held' | 'other' {
    if (press?.key === event.key || press?.command && event.key === 'Meta') return 'complete'
    return press?.command ? 'held' : 'other'
}
