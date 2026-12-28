const owned = new WeakMap<HTMLElement, number>()

/** Distinguish this menu's temporary backdrop from an external UI lock. */
export function isPageSelectInert(element: HTMLElement): boolean { return owned.has(element) && element.getAttribute('inert') === '' }

/** Match the menu/live-region paths while removing the hidden background from keyboard focus. */
export function inertOutsidePageSelect(menu: HTMLElement): () => void {
    const document = menu.ownerDocument
    const keep = [menu, ...document.querySelectorAll<HTMLElement>('[aria-live], [data-radix-focus-guard]')]
    const paths = new Set<Element>()
    for (const target of keep) for (let node: Element | null = target; node; node = node.parentElement) paths.add(node)
    const acquired: HTMLElement[] = []
    const visit = (parent: Element): void => {
        if (keep.includes(parent as HTMLElement)) return
        for (const child of parent.children) {
            if (paths.has(child)) { visit(child); continue }
            if (!(child instanceof HTMLElement) || child.matches('script, style, link, meta')) continue
            const count = owned.get(child)
            if (count !== undefined) {
                owned.set(child, count + 1); acquired.push(child)
            } else if (!child.hasAttribute('inert')) {
                owned.set(child, 1); acquired.push(child); child.setAttribute('inert', '')
            }
        }
    }
    visit(document.body)
    let released = false
    return () => {
        if (released) return
        released = true
        for (const element of acquired) {
            const count = owned.get(element)
            if (count === undefined) continue
            if (count > 1) owned.set(element, count - 1)
            else {
                owned.delete(element)
                // Preserve an independently replaced attribute; only release the value we installed.
                if (element.getAttribute('inert') === '') element.removeAttribute('inert')
            }
        }
    }
}
