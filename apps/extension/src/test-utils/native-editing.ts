/** jsdom has no browser editing engine. Native undo/event behavior is verified independently in Chromium. */
export function mockNativeEditing(doc: Document): void {
    Object.defineProperty(doc, 'execCommand', { configurable: true, value: (command: string, _showUi: boolean, text: string): boolean => {
        if (command !== 'insertText') return false
        let active = doc.activeElement
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
        if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
            const prototype = active instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            prototype.setRangeText.call(active, text, active.selectionStart ?? 0, active.selectionEnd ?? 0, 'end')
            active.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }))
            return true
        }
        // A contenteditable region: replace the document selection with one text node, as plain native typing would.
        const selection = doc.getSelection()
        if (!(active instanceof HTMLElement) || active.getAttribute('contenteditable') !== 'true' || !selection || selection.rangeCount === 0) return false
        const range = selection.getRangeAt(0)
        if (!active.contains(range.startContainer) || !active.contains(range.endContainer)) return false
        const node = doc.createTextNode(text)
        range.deleteContents()
        range.insertNode(node)
        range.setStartAfter(node)
        range.collapse(true)
        selection.removeAllRanges()
        selection.addRange(range)
        active.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }))
        return true
    } })
}
