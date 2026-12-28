/**
 * Control-click opens the context menu on macOS, but Chrome still reports it as the left button. The release may never
 * arrive, so such a press must not start a selection gesture or a drag.
 */
export function isControlClick(event: Pick<MouseEvent, 'button' | 'ctrlKey'>): boolean {
    return event.button === 0 && event.ctrlKey && navigator.userAgent.includes('Macintosh')
}
