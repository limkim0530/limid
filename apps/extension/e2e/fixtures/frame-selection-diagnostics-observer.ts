import type { DiagnosticDocument, DiagnosticEvent, DiagnosticHost, DiagnosticNode, DiagnosticObserver, DiagnosticRect,
    DiagnosticSelection, DiagnosticSnapshot, DiagnosticStyles, DiagnosticViewport, DiagnosticDocumentLabel } from './frame-selection-diagnostics-types'

/** Serialized by evaluateHandle into ONE current fixture document. All runtime dependencies are local. */
export function installFrameSelectionObserver({ token, label }: { token: string; label: DiagnosticDocumentLabel }): DiagnosticObserver {
    const originalDocument = document, originalRoot = document.documentElement, originalWindow = window
    const ids = new WeakMap<Node, number>(), events: DiagnosticEvent[] = [], shadowObservers = new Map<Element, MutationObserver>()
    let nextNode = 0, seq = 0, dropped = 0, active = true, cleaned = false
    let status: DiagnosticDocument['status'] = 'observing', missingReason: string | null = null, final: DiagnosticSnapshot | null = null
    const clock = { source: 'document-performance' as const, timeOrigin: performance.timeOrigin, eventTimeStampSource: 'event-timeStamp' as const }
    const node = (target: EventTarget | null): DiagnosticNode => {
        if (target === originalWindow) return { id: null, label: 'window' }
        if (!(target instanceof Node)) return { id: null, label: 'none' }
        let id = ids.get(target)
        if (id === undefined) { id = ++nextNode; ids.set(target, id) }
        const element = target instanceof Element ? target : target.parentElement
        const fixture = element?.closest('#text, #word, #blank')?.id
        const surface = element?.closest('limid-trigger, limid-quick-ui, .ai-trigger, .ai-card')
        const tag = element && ['html', 'body', 'p', 'span', 'iframe', 'input', 'textarea', 'button'].includes(element.localName) ? element.localName : 'node'
        return { id, label: fixture ? 'fixture:' + fixture : surface ? surface.localName.startsWith('limid-') ? surface.localName : surface.classList.contains('ai-trigger') ? 'trigger-button' : 'quick-card'
            : target === originalDocument ? 'document' : target instanceof ShadowRoot ? 'shadow-root' : tag }
    }
    const selection = (): DiagnosticSelection => {
        const value = originalDocument.getSelection()
        return { collapsed: value?.isCollapsed ?? true, length: value?.toString().length ?? 0, rangeCount: value?.rangeCount ?? 0,
            anchor: node(value?.anchorNode ?? null), anchorOffset: value?.anchorOffset ?? 0, focus: node(value?.focusNode ?? null), focusOffset: value?.focusOffset ?? 0 }
    }
    const viewport = (): DiagnosticViewport => {
        const view = originalWindow.visualViewport
        return { scrollX: originalWindow.scrollX, scrollY: originalWindow.scrollY, width: originalWindow.innerWidth, height: originalWindow.innerHeight,
            visual: view ? { offsetLeft: view.offsetLeft, offsetTop: view.offsetTop, width: view.width, height: view.height, scale: view.scale } : null }
    }
    const styles = (value: CSSStyleDeclaration): DiagnosticStyles => {
        const short = (text: string): string => text.slice(0, 80)
        return { display: short(value.display), visibility: short(value.visibility), opacity: short(value.opacity), position: short(value.position),
            left: short(value.left), top: short(value.top), width: short(value.width), height: short(value.height), transform: short(value.transform) }
    }
    const host = (element: HTMLElement): DiagnosticHost => ({ node: node(element), connected: element.isConnected, hidden: element.hidden !== false, inline: styles(element.style) })
    const rect = (value: DOMRect): DiagnosticRect => ({ x: value.x, y: value.y, width: value.width, height: value.height })
    const snapshot = (): DiagnosticSnapshot => {
        const selected = originalDocument.getSelection()
        const range = selected?.rangeCount ? selected.getRangeAt(0) : null
        return { now: performance.now(), documentElementConnected: originalRoot.isConnected, focused: originalDocument.hasFocus(), visibility: originalDocument.visibilityState,
            selection: selection(), viewport: viewport(), rangeRects: range ? Array.from(range.getClientRects()).slice(0, 4).map(rect) : [],
            targets: Array.from(originalDocument.querySelectorAll('#text, #word')).slice(0, 2).map(element => ({ node: node(element), rect: rect(element.getBoundingClientRect()) })),
            hosts: Array.from(originalDocument.querySelectorAll<HTMLElement>('limid-trigger, limid-quick-ui')).slice(0, 4)
                .flatMap(element => [element, ...(element.shadowRoot?.querySelectorAll<HTMLElement>('.ai-trigger, .ai-card') ?? [])].slice(0, 2))
                .map(element => ({ ...host(element), rect: rect(element.getBoundingClientRect()), computed: styles(getComputedStyle(element)) })) }
    }
    // Only these two snapshots read layout. Event and MutationObserver callbacks do not.
    const initialSnapshot = snapshot()
    const append = (type: string, target: EventTarget | null, event: Event | null = null, element: HTMLElement | null = null, attribute: DiagnosticEvent['attribute'] = null): void => {
        const pointer = event instanceof MouseEvent ? { x: event.clientX, y: event.clientY, button: event.button, buttons: event.buttons, detail: event.detail } : null
        events.push({ seq: ++seq, now: performance.now(), eventTimeStamp: event?.timeStamp ?? null, type, trusted: event?.isTrusted ?? null, target: node(target), selection: selection(), viewport: viewport(), pointer,
            persisted: event instanceof PageTransitionEvent ? event.persisted : null, host: element ? host(element) : null, attribute })
        if (events.length > 256) { events.shift(); dropped++ }
    }
    const inputTypes = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'keyup', 'selectionchange', 'scroll', 'resize', 'focus', 'blur', 'visibilitychange', 'pagehide', 'pageshow'] as const
    const removeListeners = (): void => {
        if (cleaned) return
        cleaned = true
        for (const type of inputTypes) originalWindow.removeEventListener(type, onEvent, true)
        documentObserver.disconnect()
        for (const observer of shadowObservers.values()) observer.disconnect()
        shadowObservers.clear()
    }
    const current = (): boolean => {
        if (!active) return false
        if (document !== originalDocument || originalDocument.documentElement !== originalRoot || !originalRoot.isConnected) {
            // Do not take a selection/geometry snapshot from a replacement document.
            active = false; status = 'replaced'; missingReason = 'original-document-or-documentElement-replaced'; removeListeners()
            return false
        }
        return true
    }
    function onEvent(event: Event): void {
        if (!current()) return
        append(event.type, event.target, event)
        if (event.type === 'pagehide') { active = false; status = 'replaced'; missingReason = 'original-pagehide'; removeListeners() }
    }
    const relevant = (element: Element): element is HTMLElement => element instanceof HTMLElement && element.matches('limid-trigger, limid-quick-ui, .ai-trigger, .ai-card')
    const surfaces = (value: Node): HTMLElement[] => value instanceof Element
        ? [...(relevant(value) ? [value] : []), ...value.querySelectorAll<HTMLElement>('limid-trigger, limid-quick-ui, .ai-trigger, .ai-card')].slice(0, 4) : []
    function observeShadow(element: HTMLElement): void {
        if (!element.matches('limid-trigger, limid-quick-ui') || shadowObservers.has(element) || shadowObservers.size >= 4) return
        function onShadowMutations(records: MutationRecord[]): void { onMutations(records) }
        const observer = new MutationObserver(onShadowMutations)
        observer.observe(element, { attributes: true, attributeFilter: ['style', 'hidden'] })
        if (element.shadowRoot) observer.observe(element.shadowRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'hidden'] })
        shadowObservers.set(element, observer)
    }
    function onMutations(records: MutationRecord[]): void {
        if (!current()) return
        for (const record of records) {
            if (record.type === 'attributes' && record.target instanceof Element && relevant(record.target)) {
                append('host-attribute', record.target, null, record.target, record.attributeName === 'hidden' ? 'hidden' : 'style')
            }
            if (record.type !== 'childList') continue
            for (const value of record.addedNodes) for (const element of surfaces(value)) { append('host-added', element, null, element); observeShadow(element) }
            for (const value of record.removedNodes) for (const element of surfaces(value)) {
                append('host-removed', element, null, element)
                shadowObservers.get(element)?.disconnect(); shadowObservers.delete(element)
            }
        }
    }
    const documentObserver = new MutationObserver(onMutations)
    documentObserver.observe(originalDocument, { childList: true, subtree: true })
    // Only relevant hosts receive attribute observation; page attributes/text are not recorded.
    for (const element of originalDocument.querySelectorAll<HTMLElement>('limid-trigger, limid-quick-ui')) observeShadow(element)
    for (const type of inputTypes) originalWindow.addEventListener(type, onEvent, { capture: true, passive: true })
    const data = (): DiagnosticDocument => ({ token, label, status, missingReason, clock, initial: initialSnapshot, final,
        timeline: { events: events.slice(), dropped, firstSeq: events[0]?.seq ?? null, lastSeq: events.at(-1)?.seq ?? null } })
    const checkToken = (candidate: string): void => { if (candidate !== token) throw new Error('Diagnostic owner token mismatch') }
    const dispose = (): void => { removeListeners() }
    const ownsDocument = (candidate: string): boolean => {
        checkToken(candidate)
        if (status !== 'observing' && status !== 'collected') return false
        if (document !== originalDocument || originalDocument.documentElement !== originalRoot || !originalRoot.isConnected) {
            active = false; status = 'replaced'; missingReason = 'original-document-or-documentElement-replaced'; removeListeners(); return false
        }
        return true
    }
    return { token, initial: data(), ownsDocument, finish(candidate) {
        checkToken(candidate)
        if (current()) {
            onMutations(documentObserver.takeRecords())
            for (const observer of shadowObservers.values()) onMutations(observer.takeRecords())
            final = snapshot(); active = false; status = 'collected'
        }
        dispose()
        return data()
    }, dispose(candidate) { checkToken(candidate); if (active) { status = 'unavailable'; missingReason = 'cleanup-without-collection' }; active = false; dispose() } }
}
