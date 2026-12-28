export interface MessageSenderInfo {
    id?: string | undefined
    url?: string | undefined
    documentId?: string | undefined
    frameId?: number | undefined
    origin?: string | undefined
    documentLifecycle?: string | undefined
    tab?: { id?: number | undefined; windowId?: number | undefined; url?: string | undefined } | undefined
}

export function isExtensionPage(sender: MessageSenderInfo, extensionId: string, page: 'options.html' | 'sidepanel.html' | 'region-capture.html'): boolean {
    if (sender.id !== extensionId || !sender.url) return false
    try {
        const url = new URL(sender.url)
        return url.protocol === 'chrome-extension:' && url.hostname === extensionId && url.pathname === `/${page}`
    } catch {
        return false
    }
}
