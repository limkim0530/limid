/**
 * Functions injected with `chrome.scripting.executeScript` into a tab's top frame. Chrome serialises each
 * function on its own, so they must stay self-contained: no imports, no outer references. The worker compiles
 * without DOM types, so the page objects are described structurally here.
 */

/** The overlay page posts this to its embedder to close itself. */
export const REGION_OVERLAY_CLOSE = 'limid.region-capture.close'

/** The overlay page keeps this port open to the side panel, which passes Esc on. */
export const REGION_OVERLAY_PORT = 'region-overlay.v1'

interface PageNode {
    setAttribute(name: string, value: string): void
    remove(): void
    append(...nodes: PageNode[]): void
    attachShadow(init: { mode: 'closed' }): { append(...nodes: PageNode[]): void }
    showPopover?(): void
    focus(options?: { preventScroll?: boolean }): void
    readonly isConnected: boolean
    readonly contentWindow?: unknown
    src?: string
}
interface PageRect { left: number; top: number; right: number; bottom: number; width: number; height: number }
interface PageMessage { source: unknown; origin: string; data: unknown }
interface PageScope {
    document: {
        activeElement: unknown
        documentElement: PageNode
        createElement(tag: string): PageNode
        images: ArrayLike<{ currentSrc: string; src: string; getBoundingClientRect(): PageRect }>
    }
    innerWidth: number
    innerHeight: number
    addEventListener(type: 'message', listener: (event: PageMessage) => void): void
    removeEventListener(type: 'message', listener: (event: PageMessage) => void): void
}

/**
 * Mounts the area overlay: a top-layer host with a closed shadow root holding our extension iframe.
 * A second mount replaces the first; the page regains its focused element when the overlay closes.
 */
export function mountRegionOverlay(url: string, closeType: string): void {
    const page = globalThis as unknown as PageScope & Record<string, unknown>
    const key = '__limidRegionOverlay'
    const replace = page[key]
    if (typeof replace === 'function') (replace as () => void)()
    const active = page.document.activeElement as Partial<PageNode> | null
    const previous = active && typeof active.focus === 'function' ? active as PageNode : null
    const host = page.document.createElement('limid-region')
    host.setAttribute('popover', 'manual')
    const important = (declarations: Record<string, string>): string => Object.entries(declarations).map(([name, value]) => `${name}: ${value} !important;`).join(' ')
    host.setAttribute('style', important({
        all: 'initial', display: 'block', position: 'fixed', inset: '0', top: '0', left: '0', width: '100vw', height: '100vh',
        'max-width': 'none', 'max-height': 'none', margin: '0', padding: '0', border: '0', background: 'transparent',
        overflow: 'hidden', 'z-index': '2147483647', opacity: '1', visibility: 'visible', transform: 'none', 'pointer-events': 'auto',
    }))
    const shadow = host.attachShadow({ mode: 'closed' })
    const frame = page.document.createElement('iframe')
    frame.setAttribute('allow', 'clipboard-write')
    frame.setAttribute('style', important({ all: 'initial', display: 'block', width: '100%', height: '100%', border: '0', margin: '0', padding: '0', background: 'transparent' }))
    frame.src = url
    shadow.append(frame)
    const origin = new URL(url).origin
    function close(): void {
        page.removeEventListener('message', onMessage)
        if (page[key] === close) page[key] = undefined
        host.remove()
        if (previous?.isConnected) {
            try { previous.focus({ preventScroll: true }) } catch { /* the element can no longer take focus */ }
        }
    }
    function onMessage(event: PageMessage): void {
        if (event.source !== frame.contentWindow || event.origin !== origin) return
        const data = event.data
        if (typeof data === 'object' && data !== null && (data as { type?: unknown }).type === closeType) close()
    }
    page.addEventListener('message', onMessage)
    page[key] = close
    page.document.documentElement.append(host)
    // The top layer covers fullscreen video and modal dialogs; engines without popovers keep the z-index.
    try { host.showPopover?.() } catch { /* already shown */ }
    // Keys stop reaching the page at once; the overlay document claims the focus itself once it has loaded.
    frame.focus()
}

export interface InjectedImageRect {
    x: number
    y: number
    width: number
    height: number
    viewportWidth: number
    viewportHeight: number
}

/** The right-clicked image's viewport rectangle, only when exactly one visible image has that address. */
export function readRegionImageRect(srcUrl: string): InjectedImageRect | null {
    const page = globalThis as unknown as PageScope
    const viewportWidth = page.innerWidth, viewportHeight = page.innerHeight
    const rects = Array.from(page.document.images)
        .filter(image => image.currentSrc === srcUrl || image.src === srcUrl)
        .map(image => image.getBoundingClientRect())
        .filter(rect => rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < viewportWidth && rect.top < viewportHeight)
    const rect = rects.length === 1 ? rects[0] : undefined
    return rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height, viewportWidth, viewportHeight } : null
}
