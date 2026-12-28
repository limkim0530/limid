export interface StorageChangeEvents {
    addListener: (listener: (changes: Record<string, unknown>, area: string) => void) => void
    removeListener: (listener: (changes: Record<string, unknown>, area: string) => void) => void
}

/** Extension pages: fires when one of these keys changed in `storage.local`. */
export function observeLocalKeys(keys: readonly string[], listener: () => void, events: StorageChangeEvents = chrome.storage.onChanged): () => void {
    const changed = (changes: Record<string, unknown>, area: string): void => { if (area === 'local' && keys.some((key) => key in changes)) listener() }
    events.addListener(changed)
    return () => events.removeListener(changed)
}
