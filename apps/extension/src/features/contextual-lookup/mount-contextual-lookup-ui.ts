import type { ContextualLookupRange, ContextualLookupUiHandle, ContextualLookupUiOptions, SourceLookupUiOptions } from './contextual-lookup-ui-api'
import { contextualLookupText } from './contextual-lookup-messages'
import { quickDisplayKeySelection } from './display-selection'
import { bindLookupGestures } from './bind-lookup-gestures'
import { quickSourceDisplay, readQuickDisplayLookup } from './quick-display-lookup'
import { mountPageContextPreview } from './mount-page-context-preview'
import { labelLookupButton } from './lookup-button-icon'
import { bindLookupCandidateBoundary, revealSelectionBar } from './lookup-candidate-boundary'
import { mountResultSelectionUi } from './mount-result-selection-ui'
import css from './contextual-lookup.css?inline'

const sheets = new WeakMap<ShadowRoot, { style: HTMLStyleElement; users: number }>()

/** A readonly textarea does not reveal a programmatic selection. Measure its wrapped line
 * inside the same shadow tree and move only the textarea, never the surrounding page. */
function revealActiveLine(field: HTMLTextAreaElement): void {
    if (field.scrollHeight <= field.clientHeight) return
    const backward = field.selectionDirection === 'backward'
    const focus = backward ? field.selectionStart : field.selectionEnd
    const text = field.value
    if (focus === 0 || focus === text.length) {
        field.scrollTop = focus === 0 ? 0 : field.scrollHeight
        return
    }
    const style = getComputedStyle(field)
    const mirror = field.ownerDocument.createElement('div')
    const scrollbar = field.offsetWidth - field.clientWidth // Quick original has no border.
    const width = parseFloat(style.width) - scrollbar - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    Object.assign(mirror.style, {
        position: 'fixed', visibility: 'hidden', pointerEvents: 'none', left: '0', top: '0',
        width: `${width}px`, font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
        whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap, wordBreak: style.wordBreak, tabSize: style.tabSize,
    })
    const content = field.ownerDocument.createTextNode(text)
    mirror.append(content)
    field.after(mirror)
    try {
        // At a soft wrap use the selected character on the active side.
        const index = !backward && field.selectionStart !== focus && text[focus - 1] !== '\n' ? focus - 1 : focus
        const range = field.ownerDocument.createRange()
        range.setStart(content, index)
        range.setEnd(content, index + 1)
        const rect = range.getBoundingClientRect()
        const line = parseFloat(style.lineHeight)
        const top = rect.top - mirror.getBoundingClientRect().top + (rect.height - line) / 2
        const height = field.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
        if (top < field.scrollTop) field.scrollTop = Math.floor(top)
        else if (top + line > field.scrollTop + height) field.scrollTop = Math.ceil(top + line - height)
    } finally {
        mirror.remove()
    }
}

/** Only this slot is mutable DOM. Requests, source normalization and speech stay in the Root. */
export function mountContextualLookupUi(initial: ContextualLookupUiOptions): ContextualLookupUiHandle {
    const { root, owner } = initial
    const doc = root.ownerDocument
    let retired = false
    const cleanups: (() => void)[] = []
    // A compact result can be the only mounted control in the card.
    const tree = root.getRootNode()
    if (tree instanceof ShadowRoot) {
        const sheet = sheets.get(tree) ?? { style: doc.createElement('style'), users: 0 }
        if (!sheet.users) {
            sheet.style.textContent = css
            tree.append(sheet.style)
            sheets.set(tree, sheet)
        }
        sheet.users++
        cleanups.push(() => {
            sheet.users--
            if (!sheet.users) { sheet.style.remove(); sheets.delete(tree) }
        })
    }
    // Measure the real row, including wrapping, waiting text and the pointer-down height hold.
    const growCard = (slot: HTMLElement, property: string): void => {
        const card = slot.closest<HTMLElement>('.ai-card')
        if (!card || typeof ResizeObserver === 'undefined') return
        const resize = new ResizeObserver(() => {
            if (!retired) card.style.setProperty(property, `${slot.getBoundingClientRect().height}px`)
        })
        resize.observe(slot)
        cleanups.push(() => { resize.disconnect(); card.style.removeProperty(property) })
    }
    if (initial.mode === 'result') {
        growCard(root, '--result-extra')
        const result = mountResultSelectionUi(initial)
        return { ...result, retire() { retired = true; result.retire(); cleanups.splice(0).forEach(cleanup => cleanup()) } }
    }
    let options: SourceLookupUiOptions = initial
    const live = (): boolean => !retired && root.isConnected && options.current()
    const text = (key: Parameters<typeof contextualLookupText>[1]): string => contextualLookupText(options.locale, key)
    const node = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, className = ''): HTMLElementTagNameMap[K] => {
        const element = doc.createElement(tag)
        if (className) element.className = className
        parent.append(element)
        return element
    }
    const listen = <K extends keyof HTMLElementEventMap>(element: HTMLElement, event: K, handler: (event: HTMLElementEventMap[K]) => void): void => {
        element.addEventListener(event, handler)
        cleanups.push(() => element.removeEventListener(event, handler))
    }
    const body = node('div', root, initial.mode === 'quick' ? 'ai-card__lookup' : 'lookup-automatic')
    let field = initial.mode === 'panel' ? initial.field : undefined
    let gestures: ReturnType<typeof bindLookupGestures> | undefined
    let resetSelection = (): void => undefined
    const cancelGestures = (): void => gestures?.cancel()
    let pagePreview: ReturnType<typeof mountPageContextPreview> | undefined
    let dismissSelection = (): boolean => false
    let automaticSlot: HTMLElement = body, sourceTools: HTMLElement | undefined, termTools: HTMLElement | undefined
    const cancelPending = (): void => { cancelGestures(); resetSelection(); pagePreview?.cancel() }
    let refresh = (): void => undefined
    if (initial.mode === 'quick') {
        const identityNode = node('div', body, 'ai-card__lookup-identity')
        identityNode.tabIndex = -1
        const currentTerm = node('p', identityNode, 'ai-card__lookup-term'), actions = node('div', identityNode, 'ai-card__actions')
        const button = (parent: HTMLElement, callback: () => void): HTMLButtonElement => {
            const result = node('button', parent, 'ai-btn')
            result.type = 'button'
            listen(result, 'click', () => { cancelGestures(); if (live()) callback() })
            return result
        }
        const view = () => options.mode === 'quick' ? options.view : initial.view
        termTools = node('span', actions, 'ai-card__slot')
        const speech = button(actions, () => view().onListen())
        speech.classList.add('ai-btn--icon', 'speak-button')
        const source = node('div', body, 'ai-card__lookup-source')
        body.prepend(source)
        sourceTools = source
        const sourceField = node('textarea', source)
        field = sourceField
        sourceField.readOnly = true; sourceField.spellcheck = false; sourceField.rows = 1
        sourceField.value = quickSourceDisplay(initial.view.text)
        const actionSlot = node('div', source, 'lookup-candidate-slot')
        // The waiting notice disappears on press too. Reserve it with the buttons until click.
        automaticSlot = actionSlot
        growCard(actionSlot, '--source-extra')
        const lookupActions = node('div', actionSlot, 'selection-bar ai-card__lookup-actions')
        let lastSelection = { start: sourceField.selectionStart, end: sourceField.selectionEnd }
        let candidate: ContextualLookupRange | undefined
        const readCandidate = (): ContextualLookupRange | undefined => {
            const actual = readQuickDisplayLookup(sourceField, view())
            if (!candidate || candidate.start !== actual?.start || candidate.end !== actual?.end) candidate = undefined
            return candidate
        }
        const submit = (translate = false): void => {
            lastSelection = { start: sourceField.selectionStart, end: sourceField.selectionEnd }
            const range = readCandidate()
            if (!range) refresh()
            else if (translate) view().onTranslate(range)
            else view().onQuery(range)
        }
        const termLabel = node('span', lookupActions, 'selection-preview')
        const translate = button(lookupActions, () => submit(true))
        translate.classList.add('accent', 'small', 'lookup-translate')
        const query = button(lookupActions, submit)
        query.classList.add('accent', 'small', 'lookup-submit')
        const clear = button(lookupActions, () => dismissSelection())
        clear.classList.add('ai-btn--icon', 'selection-cancel')
        const boundary = bindLookupCandidateBoundary(sourceField, query, actionSlot, () => !retired && options.owner === owner, () => {
            candidate = undefined
            lastSelection = { start: sourceField.selectionStart, end: sourceField.selectionEnd }
            cancelGestures()
            refresh()
        }, translate, clear)
        dismissSelection = () => {
            if (!live() || lookupActions.hidden) return false
            boundary.clear()
            sourceField.focus({ preventScroll: true })
            return true
        }
        cleanups.push(() => boundary.retire())
        resetSelection = boundary.clear
        const select = (): void => { if (live() && boundary.canRead()) { lastSelection = { start: sourceField.selectionStart, end: sourceField.selectionEnd }; candidate = readQuickDisplayLookup(sourceField, view()); refresh() } }
        listen(sourceField, 'select', () => { if (lastSelection.start !== sourceField.selectionStart || lastSelection.end !== sourceField.selectionEnd) select() })
        listen(sourceField, 'pointerup', select)
        listen(sourceField, 'keyup', event => { if (!event.isComposing && event.key !== 'Process') select() })
        listen(sourceField, 'keydown', event => {
            if (!live() || event.defaultPrevented || event.altKey || event.isComposing) return
            if (event.key === 'Enter' && event.isTrusted && !event.ctrlKey && !event.metaKey && !event.shiftKey && candidate) {
                event.preventDefault()
                cancelGestures()
                submit()
                return
            }
            const next = quickDisplayKeySelection(sourceField.value, { start: sourceField.selectionStart, end: sourceField.selectionEnd, direction: sourceField.selectionDirection }, event.key, event.shiftKey, event.ctrlKey || event.metaKey)
            if (!next) return
            event.preventDefault()
            sourceField.setSelectionRange(next.start, next.end, next.direction)
            select()
            revealActiveLine(sourceField)
        })
        listen(sourceField, 'compositionstart', () => { if (live()) view().onComposition(true) })
        listen(sourceField, 'compositionend', () => { if (live()) view().onComposition(false) })
        initial.onElements(sourceField, identityNode)
        cleanups.push(() => initial.onElements(null, null))
        refresh = (): void => {
            const current = view()
            identityNode.hidden = !current.currentTerm
            currentTerm.textContent = current.currentTerm ? text('current') + current.currentTerm : ''
            speech.hidden = !current.speechAvailable; speech.disabled = current.blocked && !current.speaking
            labelLookupButton(speech, '', current.speaking ? 'stop' : 'speaker')
            speech.setAttribute('aria-label', speech.title = text(current.speaking ? 'stopReading' : 'listen'))
            speech.setAttribute('aria-pressed', String(current.speaking))
            sourceField.setAttribute('aria-label', text('source'))
            sourceField.title = text('hint')
            const range = readCandidate(), term = range && current.text.slice(range.start, range.end)
            lookupActions.hidden = query.disabled = translate.disabled = !term
            termLabel.textContent = term ? Array.from(term).slice(0, 80).join('') : ''
            query.textContent = text('action'); query.title = text('actionHint')
            translate.textContent = text('translate'); translate.setAttribute('aria-label', text('translateLabel'))
            if (term) revealSelectionBar(lookupActions)
            clear.setAttribute('aria-label', clear.title = text('cancel'))
        }
    }
    const automatic = node('div', automaticSlot, initial.mode === 'quick' ? 'ai-card__lookup-automatic' : 'lookup-automatic-row')
    const status = node('p', automatic, initial.mode === 'quick' ? 'ai-card__muted' : 'hint')
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.hidden = true
    if (field) gestures = bindLookupGestures(field, () => options, waiting => { status.hidden = !waiting; status.textContent = waiting ? text('waiting') : '' })
    if (initial.mode === 'quick' && initial.view.pageContext) pagePreview = mountPageContextPreview(body,
        () => ({ locale: options.locale, view: options.mode === 'quick' ? options.view : initial.view }), live, cancelPending)
    const update = (): void => {
        refresh()
        automatic.hidden = !options.automatic
        gestures?.update()
        pagePreview?.update()
    }
    update()
    return {
        ...(sourceTools && termTools ? { sourceTools, termTools } : {}),
        update(next) { if (retired || next.owner !== owner || next.root !== root || next.mode === 'result' || next.mode !== initial.mode) return; options = next; update() },
        cancelPending,
        ...(pagePreview ? { preview: pagePreview.open } : {}),
        dismiss: () => !!pagePreview?.dismiss() || dismissSelection(),
        retire() { if (retired) return; retired = true; pagePreview?.retire(); gestures?.retire(); cleanups.splice(0).forEach(cleanup => cleanup()); body.remove() },
    }
}
