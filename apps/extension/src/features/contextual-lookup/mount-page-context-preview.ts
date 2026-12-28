import type { Locale, PageContextFailure, PageContextPreparation, QuickLookupView } from './contextual-lookup-ui-api'
import { contextualLookupText } from './contextual-lookup-messages'

/** Local presentation only; all source reads and acceptance use the captured Root wrapper. */
export function mountPageContextPreview(root: HTMLElement, read: () => { locale: Locale; view: QuickLookupView }, live: () => boolean, cancelPending: () => void) {
    const doc = root.ownerDocument, id = `page-context-${crypto.randomUUID()}`
    const node = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, className = ''): HTMLElementTagNameMap[K] => {
        const value = doc.createElement(tag); value.className = className; parent.append(value); return value
    }
    const body = node('div', root, 'ai-card__page-context')
    const preview = node('div', body, 'ai-card__page-preview'), title = node('p', preview, 'ai-card__lookup-term')
    const source = node('p', preview, 'ai-card__muted'), content = node('div', preview, 'ai-card__page-text')
    const note = node('p', preview, 'ai-card__muted')
    content.before(note)
    const actions = node('div', preview, 'ai-card__actions')
    const send = node('button', actions, 'ai-btn ai-btn--primary'), cancelButton = node('button', actions, 'ai-btn')
    const status = node('p', body, 'ai-card__muted')
    send.type = cancelButton.type = 'button'
    title.id = `${id}-title`; preview.tabIndex = -1
    preview.setAttribute('role', 'group'); preview.setAttribute('aria-labelledby', title.id)
    content.setAttribute('role', 'region'); content.setAttribute('aria-labelledby', title.id); content.tabIndex = -1
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite')
    let preparation: PageContextPreparation | undefined, failure: PageContextFailure | undefined, retired = false, presented = false
    let returnFocus: { tree: Document | ShadowRoot; origin: Element | null; documentOrigin: Element | null } | undefined
    const text = (key: Parameters<typeof contextualLookupText>[1]) => contextualLookupText(read().locale, key)
    const notify = (open: boolean): void => { if (open === presented) return; presented = open; read().view.onPagePreview?.(open) }
    const cancel = (): void => { returnFocus = undefined; preparation?.cancel(); preparation = undefined; failure = undefined; content.replaceChildren(); notify(false) }
    const restoreFocus = (): void => {
        if (!returnFocus) return
        if (retired || !live() || !read().view.pageContext) { returnFocus = undefined; return }
        const view = read().view.actionButton?.()
        if (!view || preparation || view.hidden || view.disabled || !view.isConnected || !view.getClientRects().length) return
        const intent = returnFocus; returnFocus = undefined
        if (intent.tree.activeElement !== intent.origin && intent.tree.activeElement && intent.tree.activeElement !== doc.body) return
        if (doc.activeElement !== intent.documentOrigin && doc.activeElement !== doc.body) return
        view.focus()
    }
    const update = (): void => {
        if (retired) return
        const current = read().view, ready = !!preparation && live() && preparation.current()
        if (preparation && !ready && !failure) failure = 'changed'
        body.hidden = !preparation && !failure
        preview.hidden = !preparation; title.textContent = text('pageTitle')
        notify(!!preparation)
        send.textContent = text('pageSend'); send.disabled = !ready || current.blocked
        cancelButton.textContent = text('pageCancel')
        source.textContent = preparation ? `${text(preparation.kind === 'page' ? 'pagePassage' : 'pageControl')} · ${Array.from(preparation.text).length}/2000` : ''
        note.textContent = text('pageReady')
        status.hidden = !failure
        status.textContent = failure ? text(failure === 'changed' ? 'pageChanged' : failure === 'too-large' ? 'pageLarge' : 'pageUnavailable') : ''
        restoreFocus()
    }
    const onView = (event: MouseEvent): void => {
        const current = read().view, capability = current.pageContext
        if (!event.isTrusted || retired || !live() || current.blocked || !capability || preparation) return
        const tree = root.getRootNode() as Document | ShadowRoot, origin = tree.activeElement, documentOrigin = doc.activeElement
        const ownsFocus = origin instanceof HTMLButtonElement && origin.contains(event.target as Node)
        cancelPending(); cancel()
        try {
            const result = capability.prepare(() => { if (live() && preparation) { failure = 'changed'; update() } })
            if (typeof result === 'string') failure = result
            else {
                preparation = result
                const { start, end } = result.contextualLookup, mark = doc.createElement('mark')
                mark.textContent = result.text.slice(start, end)
                content.replaceChildren(doc.createTextNode(result.text.slice(0, start)), mark, doc.createTextNode(result.text.slice(end)))
            }
        } catch { failure = 'unavailable' }
        update()
        const lostToHiddenView = (!tree.activeElement || tree.activeElement === doc.body)
            && (doc.activeElement === documentOrigin || doc.activeElement === doc.body)
        if (live() && ownsFocus && (tree.activeElement === origin || lostToHiddenView)) {
            if (!preparation) { current.actionButton?.()?.focus(); return }
            preview.focus({ preventScroll: true })
            root.closest<HTMLElement>('.ai-card__controls')?.scrollTo(0, 0)
        }
    }
    const onSend = (event: MouseEvent): void => {
        if (!event.isTrusted || !live() || read().view.blocked || !preparation) return
        const { start, end } = preparation.contextualLookup, nodes = content.childNodes
        if (nodes.length !== 3 || nodes[0]?.textContent !== preparation.text.slice(0, start) || !(nodes[1] instanceof HTMLElement)
            || nodes[1].tagName !== 'MARK' || nodes[1].textContent !== preparation.text.slice(start, end)
            || nodes[2]?.textContent !== preparation.text.slice(end)) {
            preparation.cancel(); failure = 'changed'; update(); return
        }
        try {
            const result = preparation.confirm()
            if (typeof result === 'string') failure = result
        } catch { preparation?.cancel(); failure = 'unavailable' }
        if (live()) update()
    }
    const dismiss = (): boolean => {
        if (retired || !live() || !preparation) return false
        const tree = root.getRootNode() as Document | ShadowRoot, origin = tree.activeElement, documentOrigin = doc.activeElement
        cancel(); returnFocus = { tree, origin, documentOrigin }; update()
        // The trigger becomes focusable after React leaves the preview.
        doc.defaultView?.requestAnimationFrame(restoreFocus)
        return true
    }
    const onCancel = (event: MouseEvent): void => { if (event.isTrusted) dismiss() }
    const onPreviewKey = (event: KeyboardEvent): void => {
        if (!event.isTrusted || !live() || event.target !== preview || event.ctrlKey || event.metaKey || event.altKey) return
        const distance = event.key === 'ArrowDown' ? 24 : event.key === 'ArrowUp' ? -24 : event.key === 'PageDown' ? 200 : event.key === 'PageUp' ? -200
            : event.key === 'Home' ? -content.scrollHeight : event.key === 'End' ? content.scrollHeight : 0
        if (distance) { event.preventDefault(); (root.closest<HTMLElement>('.ai-card__controls') ?? content).scrollBy(0, distance) }
    }
    send.addEventListener('click', onSend); cancelButton.addEventListener('click', onCancel)
    preview.addEventListener('keydown', onPreviewKey)
    update()
    return { update, open: onView, dismiss, cancel: () => { cancel(); update() }, retire: () => {
        if (retired) return; retired = true; cancel()
        send.removeEventListener('click', onSend); cancelButton.removeEventListener('click', onCancel); body.remove()
        preview.removeEventListener('keydown', onPreviewKey)
    } }
}
