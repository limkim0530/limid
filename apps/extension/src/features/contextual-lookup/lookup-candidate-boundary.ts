/** The source and its live submit button own a temporary selection, never the executed task. */
export function bindLookupCandidateBoundary(field: HTMLTextAreaElement, submit: HTMLButtonElement, slot: HTMLElement, current: () => boolean, onClear: () => void, cancel?: HTMLButtonElement) {
    const doc = field.ownerDocument, view = doc.defaultView
    let retired = false
    const available = (element: HTMLElement): boolean => element.isConnected && !element.matches(':disabled')
        && !element.closest('[hidden], [inert]') && (!element.checkVisibility || element.checkVisibility())
    const owns = (): boolean => !retired && current()
    const contains = (target: EventTarget | null): boolean => target instanceof Node
        && (target === field && available(field) || available(submit) && submit.contains(target) || !!cancel && available(cancel) && cancel.contains(target))
    const clear = (): void => {
        if (!owns()) return
        // Queued select/keyup events and a later focus must not revive the old native range.
        if (field.isConnected && field.selectionStart !== field.selectionEnd) field.setSelectionRange(field.selectionEnd, field.selectionEnd)
        onClear()
    }
    const blurred = (event: FocusEvent): void => { if (!contains(event.relatedTarget)) clear() }
    const height = bindSelectionHeight(slot, event => owns() && !event.composedPath().some(contains), clear)
    const inactive = (): void => { height.release(); clear() }
    const hidden = (): void => { if (doc.visibilityState === 'hidden') inactive() }
    field.addEventListener('blur', blurred)
    submit.addEventListener('blur', blurred)
    cancel?.addEventListener('blur', blurred)
    doc.addEventListener('visibilitychange', hidden)
    view?.addEventListener('blur', inactive)
    return {
        canRead(): boolean {
            const tree = field.getRootNode() as Document | ShadowRoot
            return owns() && available(field) && doc.visibilityState !== 'hidden' && tree.activeElement === field
        },
        clear,
        retire(): void {
            if (retired) return
            retired = true
            height.retire()
            field.removeEventListener('blur', blurred)
            submit.removeEventListener('blur', blurred)
            cancel?.removeEventListener('blur', blurred)
            doc.removeEventListener('visibilitychange', hidden)
            view?.removeEventListener('blur', inactive)
        },
    }
}

/** Keep the pressed target still until click, including a press across a shadow boundary. */
export function bindSelectionHeight(slot: HTMLElement, shouldHold: (event: PointerEvent) => boolean, onHold?: () => void) {
    const doc = slot.ownerDocument, view = doc.defaultView
    let heldMinHeight: string | undefined, releaseFrame: number | undefined
    const release = (): void => {
        if (releaseFrame !== undefined) view?.cancelAnimationFrame(releaseFrame)
        releaseFrame = undefined
        if (heldMinHeight !== undefined) { slot.style.minHeight = heldMinHeight; heldMinHeight = undefined }
    }
    const pointed = (event: PointerEvent): void => {
        release()
        if (!shouldHold(event)) return
        const height = slot.getBoundingClientRect().height
        if (height > 0) { heldMinHeight = slot.style.minHeight; slot.style.minHeight = `${height}px` }
        onHold?.()
    }
    const pointerEnded = (): void => {
        if (heldMinHeight !== undefined) releaseFrame = view?.requestAnimationFrame(release)
    }
    doc.addEventListener('pointerdown', pointed, true)
    doc.addEventListener('pointerup', pointerEnded, true)
    doc.addEventListener('pointercancel', release, true)
    doc.addEventListener('click', release, true)
    view?.addEventListener('blur', release)
    return {
        release,
        retire() {
            release()
            doc.removeEventListener('pointerdown', pointed, true)
            doc.removeEventListener('pointerup', pointerEnded, true)
            doc.removeEventListener('pointercancel', release, true)
            doc.removeEventListener('click', release, true)
            view?.removeEventListener('blur', release)
        },
    }
}

/** In very short windows only the enclosing controls can be clipped. Never scroll the text or page. */
export function revealSelectionBar(bar: HTMLElement): void {
    const parent = bar.closest('.ai-card__body, .workspace-source')
    if (!parent || parent.scrollHeight <= parent.clientHeight) return
    const top = parent.getBoundingClientRect().top + parent.clientTop, box = bar.getBoundingClientRect()
    const delta = box.top < top ? box.top - top : Math.max(0, box.bottom - top - parent.clientHeight)
    if (delta) parent.scrollTop += delta
}
