import { REGION_OVERLAY_PORT } from '../region-overlay'

/**
 * Esc for an area overlay that never got the keyboard. A click in the side panel keeps the browser's focus
 * there, and no extension API moves it to the page: the panel receives the key and passes it on.
 */

/** Overlay page: reachable while its tab is visible, so a panel never closes an overlay the user cannot see. */
export function acceptEscape(close: () => void): void {
    let port: chrome.runtime.Port | undefined
    const update = (): void => {
        if (document.hidden) {
            port?.disconnect()
            port = undefined
        } else if (!port) {
            port = chrome.runtime.connect({ name: REGION_OVERLAY_PORT })
            port.onMessage.addListener(close)
        }
    }
    document.addEventListener('visibilitychange', update)
    update()
}

/** Side panel: while its window shows an overlay, Esc belongs to that overlay and leaves the panel's own text alone. */
export function forwardEscape(windowId: number | undefined): void {
    const overlays = new Set<chrome.runtime.Port>()
    chrome.runtime.onConnect.addListener((port) => {
        const { url, tab } = port.sender ?? {}
        if (port.name !== REGION_OVERLAY_PORT || tab?.windowId !== windowId || !url?.startsWith(chrome.runtime.getURL('/region-capture.html'))) return
        overlays.add(port)
        port.onDisconnect.addListener(() => overlays.delete(port))
    })
    window.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.isComposing || !overlays.size) return
        event.preventDefault()
        event.stopImmediatePropagation()
        for (const overlay of overlays) overlay.postMessage('close')
    }, true)
}
