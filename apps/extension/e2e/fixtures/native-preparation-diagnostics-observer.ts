import type { PreparationControl, PreparationDocument, PreparationEvent, PreparationNode, PreparationObserver, PreparationSelection, PreparationSnapshot, PreparationState, PreparationUI } from './native-preparation-diagnostics-types'

/** Serialized into one original Document. Runtime dependencies stay inside this closure. */
export function installPreparationObserver({ token, label, selector }: { token: string; label: 'root' | 'target'; selector: '#field' | '#text-input' | '#ta' | null }): PreparationObserver {
    const originalDocument = document, originalRoot = document.documentElement, originalWindow = window
    const field = selector ? originalDocument.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector) : null
    const ids = new WeakMap<Node, number>(), events: PreparationEvent[] = []
    let nextNode = 0, seq = 0, dropped = 0, active = true, cleaned = false
    let status: PreparationDocument['status'] = 'observing', reason: string | null = null, final: PreparationSnapshot | null = null
    let shadowHost: Element | null = null, shadowObserver: MutationObserver | null = null, lastUI = ''
    const clock = { source: 'document-performance' as const, timeOrigin: performance.timeOrigin, eventTimeStampSource: 'event-timeStamp' as const }
    const node = (target: EventTarget | null): PreparationNode => {
        if (!(target instanceof Node)) return { id: null, tag: target === originalWindow ? 'window' : 'none', fixtureId: null, inputType: null }
        let id = ids.get(target)
        if (id === undefined) { id = ++nextNode; ids.set(target, id) }
        const element = target instanceof Element ? target : null
        const tag = target === originalDocument ? 'document' : element && ['html', 'body', 'p', 'span', 'iframe', 'input', 'textarea', 'button', 'select', 'div', 'limid-quick-ui'].includes(element.localName) ? element.localName : 'node'
        const fixtureId = element && ['field', 'text-input', 'ta', 'text'].includes(element.id) ? element.id : null
        const inputType = element instanceof HTMLInputElement && ['text', 'search', 'url', 'tel'].includes(element.type) ? element.type : null
        return { id, tag, fixtureId, inputType }
    }
    const control = (): PreparationControl | null => field ? { node: node(field), connected: field.isConnected, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection } : null
    const selection = (): PreparationSelection => {
        const value = originalDocument.getSelection()
        return { length: value?.toString().length ?? 0, rangeCount: value?.rangeCount ?? 0, collapsed: value?.isCollapsed ?? true,
            anchor: node(value?.anchorNode ?? null), focus: node(value?.focusNode ?? null), anchorOffset: value?.anchorOffset ?? 0, focusOffset: value?.focusOffset ?? 0 }
    }
    const state = (): PreparationState => {
        let deep = originalDocument.activeElement
        while (deep?.shadowRoot?.activeElement) deep = deep.shadowRoot.activeElement
        return { now: performance.now(), focused: originalDocument.hasFocus(), visibility: originalDocument.visibilityState,
            activeElement: node(originalDocument.activeElement), deepActiveElement: node(deep), control: control(), selection: selection() }
    }
    const ui = (): PreparationUI => {
        const card = originalDocument.querySelector('limid-quick-ui')?.shadowRoot?.querySelector('.ai-card') ?? null
        const body = card?.querySelector<HTMLElement>('.ai-card__body') ?? null
        const action = card?.querySelector<HTMLButtonElement>('.ai-card__picker')?.dataset.value ?? null
        const button = (name: string): boolean | null => card?.querySelector<HTMLButtonElement>('button[aria-label="' + name + '"]')?.disabled ?? null
        const cardStatus = card?.getAttribute('data-status') ?? null
        return { card: node(card), body: node(body), status: cardStatus && ['idle', 'pending', 'loading', 'streaming', 'completed', 'cancelled', 'error', 'failed'].includes(cardStatus) ? cardStatus : null,
            action: action && ['translate', 'polish', 'summarize', 'analyze', 'big-bang', 'make-sentences'].includes(action) ? action : null,
            backDisabled: button('Back'), forwardDisabled: button('Forward'), bodyScrollTop: body?.querySelector('.ai-card__reading')?.scrollTop ?? null,
            taskIdentity: { status: 'unavailable', reason: 'no-public-task-projection' }, stackIdentity: { status: 'unavailable', reason: 'no-public-stack-projection' } }
    }
    const snapshot = (): PreparationSnapshot => {
        const selected = originalDocument.getSelection(), range = selected?.rangeCount ? selected.getRangeAt(0) : null
        const rect = (value: DOMRect) => ({ x: value.x, y: value.y, width: value.width, height: value.height })
        const controlRect = field?.getBoundingClientRect(), style = field ? originalWindow.getComputedStyle(field) : null, visual = originalWindow.visualViewport
        const host = originalDocument.querySelector<HTMLElement>('limid-quick-ui')
        const rects = [...(controlRect ? [rect(controlRect)] : []), ...(range && typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()).slice(0, 15).map(rect) : [])].slice(0, 16)
        return { ...state(), rootConnected: originalRoot.isConnected, rects,
            viewport: { width: originalWindow.innerWidth, height: originalWindow.innerHeight, scrollX: originalWindow.scrollX, scrollY: originalWindow.scrollY,
                visual: visual ? { width: visual.width, height: visual.height, offsetLeft: visual.offsetLeft, offsetTop: visual.offsetTop, scale: visual.scale } : null },
            controlVisible: field ? field.isConnected && style?.display !== 'none' && style?.visibility !== 'hidden' && (controlRect?.width ?? 0) > 0 && (controlRect?.height ?? 0) > 0 : null,
            ui: ui(), presentation: { navigatorLanguage: originalWindow.navigator.language.slice(0, 80), preferredColorScheme: originalWindow.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
                documentLanguage: originalRoot.lang === '' ? null : originalRoot.lang.slice(0, 80), productLanguage: host?.lang === '' ? null : host?.lang.slice(0, 80) ?? null, productTheme: host?.getAttribute('data-theme')?.slice(0, 80) ?? null } }
    }
    const eventTypes = ['focus', 'blur', 'visibilitychange', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'selectionchange', 'input', 'change', 'resize', 'scroll', 'pagehide'] as const
    const cleanup = (): void => {
        if (cleaned) return
        cleaned = true
        for (const type of eventTypes) originalWindow.removeEventListener(type, onEvent, true)
        documentObserver.disconnect(); shadowObserver?.disconnect(); shadowObserver = null; shadowHost = null
    }
    const current = (): boolean => {
        if (document === originalDocument && originalDocument.documentElement === originalRoot && originalRoot.isConnected) return true
        active = false; status = 'replaced'; reason = 'original-document-or-root-replaced'; cleanup(); return false
    }
    const append = (type: string, event: Event | null = null, withUI = false): void => {
        const keyboard = event instanceof KeyboardEvent ? event : null
        events.push({ ...state(), seq: ++seq, type, eventTimeStamp: event?.timeStamp ?? null, trusted: event?.isTrusted ?? null, target: node(event?.target ?? originalDocument),
            modifiers: keyboard ? { alt: keyboard.altKey, ctrl: keyboard.ctrlKey, meta: keyboard.metaKey, shift: keyboard.shiftKey } : null, ui: withUI ? ui() : null })
        if (events.length > 128) { events.shift(); dropped++ }
    }
    const uiChanged = (): void => { const next = JSON.stringify(ui()); if (next !== lastUI) { lastUI = next; append('ui-state', null, true) } }
    const observerFailure = (): void => { active = false; status = 'unavailable'; reason = 'observer-event-read-failed'; cleanup() }
    function onEvent(event: Event): void {
        if (!active || !current()) return
        try {
            append(event.type, event, event.type === 'scroll' || event.type === 'change')
            if (event.type === 'change' || event.type === 'input') uiChanged()
            if (event.type === 'pagehide') { active = false; status = 'replaced'; reason = 'original-pagehide'; cleanup() }
        } catch { observerFailure() }
    }
    function onMutations(): void {
        if (!active || !current()) return
        try {
            const host = originalDocument.querySelector('limid-quick-ui')
            if (host !== shadowHost) {
                shadowObserver?.disconnect(); shadowObserver = null; shadowHost = host
                if (host?.shadowRoot) {
                    shadowObserver = new MutationObserver(onMutations)
                    shadowObserver.observe(host.shadowRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status', 'data-value', 'disabled', 'aria-expanded'] })
                }
            }
            uiChanged()
        } catch { observerFailure() }
    }
    const initial = snapshot() // No installed listeners can leak if the first layout read fails.
    const documentObserver = new MutationObserver(onMutations)
    documentObserver.observe(originalDocument, { subtree: true, childList: true })
    for (const type of eventTypes) originalWindow.addEventListener(type, onEvent, { capture: true, passive: true })
    onMutations()
    const data = (): PreparationDocument => ({ token, label, status, reason, clock, initial, final,
        timeline: { events: events.slice(), dropped, firstSeq: events[0]?.seq ?? null, lastSeq: events.at(-1)?.seq ?? null } })
    const checkToken = (candidate: string): void => { if (candidate !== token) throw new Error('Preparation observer token mismatch') }
    return { token, initial: data(), ownsDocument(candidate) { checkToken(candidate); return (status === 'observing' || status === 'collected') && current() },
        finish(candidate) {
            checkToken(candidate)
            if (active && current()) { onMutations(); if (active) { final = snapshot(); active = false; status = 'collected' } }
            cleanup(); return data()
        }, dispose(candidate) {
            checkToken(candidate)
            if (status === 'observing') { status = 'unavailable'; reason = 'disposed-before-collection' }
            active = false; cleanup()
        } }
}
