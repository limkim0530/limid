const KEYBOARD_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' '])

/** Display only: no focus moves, gesture interception, timers, storage or messages. */
export function observeInputModality(root: HTMLElement): () => void {
    const document = root.ownerDocument
    root.dataset.inputModality = 'pointer'
    const pointer = (): void => { root.dataset.inputModality = 'pointer' }
    const keyboard = (event: KeyboardEvent): void => {
        if (!event.ctrlKey && !event.metaKey && !event.altKey && KEYBOARD_KEYS.has(event.key)) root.dataset.inputModality = 'keyboard'
    }
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', keyboard, true)
    return () => {
        document.removeEventListener('pointerdown', pointer, true)
        document.removeEventListener('keydown', keyboard, true)
        delete root.dataset.inputModality
    }
}
