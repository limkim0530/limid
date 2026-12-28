import type { CardSizingContext, CardSizingUiHandle } from './card-sizing-ui-api'
import { cardSizeBounds, createCardSizing, dragCardSize, resolveCardSize, stepCardSize, type CardDimensions, type SizeAxis } from './card-sizing'
import { cardSizingText } from './card-sizing-messages'
import { isControlClick } from '../../ui/control-click'
import css from './card-sizing.css?inline'

export function mountCardSizingUi(slot: HTMLElement, context: CardSizingContext): CardSizingUiHandle {
    const { host } = context, preferences = createCardSizing(), root = slot.getRootNode(), card = slot.closest<HTMLElement>('.ai-card')
    const style = document.createElement('style'); style.textContent = css
    const button = document.createElement('button'); button.type = 'button'; button.className = 'ai-btn ai-card__size'
    button.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown Home')
    button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-controls', 'ai-card-size-panel')
    const panel = document.createElement('div'); panel.id = 'ai-card-size-panel'; panel.className = 'ai-size-panel'; panel.hidden = true; panel.setAttribute('role', 'group')
    const readout = document.createElement('output'), steps = document.createElement('div'); steps.className = 'ai-size-panel__steps'
    readout.setAttribute('aria-live', 'off')
    const feedback = document.createElement('span'); feedback.className = 'ai-size-feedback'; feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite')
    let current = context.current(), disposed = false, open = false, suppressClick = false, drawer = false
    let drag: { id: number; x: number; y: number; start: CardDimensions; moved: boolean } | undefined
    const controls: { button: HTMLButtonElement; axis: SizeAxis; delta: number; key: 'decreaseWidth' | 'increaseWidth' | 'decreaseHeight' | 'increaseHeight' }[] = []
    const measure = (): CardDimensions => { const box = host.getBoundingClientRect(); return { width: box.width, height: box.height } }
    // A temporary selection row must never become part of the next manual size.
    const baseSize = (): CardDimensions => {
        const size = measure()
        const extra = (name: string) => parseFloat(card?.style.getPropertyValue(name) ?? '') || 0
        size.height = parseFloat(host.style.getPropertyValue('--ai-card-height')) || size.height - extra('--source-extra') - extra('--result-extra')
        return size
    }
    const viewport = (): CardDimensions => ({ width: Math.min(innerWidth, document.documentElement.clientWidth || innerWidth), height: innerHeight })
    const header = card?.querySelector('.ai-card__header')
    const lineHeight = (): number => Number.parseFloat(getComputedStyle(card?.querySelector('.ai-card__result') ?? slot).lineHeight) || 24
    // The absolute grip has no bearing on the minimum height.
    const framework = (): number => {
        const tools = card?.querySelector('.ai-card__tools')?.getBoundingClientRect().height ?? 0
        return (header?.getBoundingClientRect().height ?? 40) + tools + lineHeight() + 2 + (drawer ? 48 : 0)
    }
    const cut = (element: Element | null | undefined): boolean => !!element && element.scrollHeight - element.clientHeight > 1
    /** Whether the normal spacing leaves text out of view. Measured without the tight one, so the answer never depends on the previous. */
    const squeezed = (): boolean => {
        host.removeAttribute('data-short')
        const source = card?.querySelector('.ai-card__lookup textarea')
        return ['.ai-card__body', '.ai-card__controls', '.ai-card__reading'].some(name => cut(card?.querySelector(name)))
            || !!source && cut(source) && source.clientHeight < Number.parseFloat(getComputedStyle(source).maxHeight) - 1
    }
    const siteModel = (): Element | null | undefined => card?.querySelector('.ai-card__site-model')
    const bounds = () => cardSizeBounds(viewport(), framework(), siteModel()?.getBoundingClientRect().height)
    const activeElement = (): Element | null => root instanceof ShadowRoot ? root.activeElement : document.activeElement
    const text = () => cardSizingText(current.locale)
    const read = (): string => { const size = measure(); return `${text().width} ${Math.round(size.width)} · ${text().height} ${Math.round(size.height)} px` }
    const setStyle = (name: string, value: string): boolean => { if (host.style.getPropertyValue(name) === value) return false; if (value) host.style.setProperty(name, value); else host.style.removeProperty(name); return true }

    function placePanel(): void {
        if (!open) return
        const size = viewport(), box = host.getBoundingClientRect(), width = Math.min(320, size.width - 16)
        panel.style.width = `${width}px`; panel.style.maxHeight = `${Math.max(0, size.height - 16)}px`; panel.setAttribute('data-floating', '')
        const height = panel.getBoundingClientRect().height
        let x = box.right - width, y: number | undefined
        if (box.bottom + height + 12 <= size.height) y = box.bottom + 4
        else if (box.top - height >= 12) y = box.top - height - 4
        else if (box.right + width + 12 <= size.width) { x = box.right + 4; y = box.top }
        else if (box.left - width >= 12) { x = box.left - width - 4; y = box.top }
        drawer = y === undefined
        panel.toggleAttribute('data-floating', !drawer)
        if (y === undefined) {
            hidePopover()
            panel.style.width = 'calc(100% - var(--grip))'
            panel.style.maxHeight = `${Math.max(44, Math.min(180, box.height - framework() + 44))}px`
        } else {
            if (typeof panel.showPopover === 'function') {
                panel.setAttribute('popover', 'manual')
                if (!panel.matches(':popover-open')) panel.showPopover()
            }
            panel.style.left = `${Math.max(8, Math.min(x, size.width - width - 8))}px`
            panel.style.top = `${Math.max(8, Math.min(y, size.height - height - 8))}px`
        }
    }
    function refresh(): void {
        if (disposed) return
        const tools = card?.querySelector('.ai-card__tools')
        if (tools) {
            resize.observe(tools)
            const actions = tools.querySelector('.ai-card__primary-actions')
            if (actions) resize.observe(actions)
            tools.toggleAttribute('data-scroll', tools.scrollHeight > tools.clientHeight)
        }
        const note = siteModel(), result = card?.querySelector('.ai-card__result')
        if (note) resize.observe(note)
        if (result) resize.observe(result)
        placePanel()
        const size = resolveCardSize(current.layout, preferences.get(current.layout), bounds())
        const widthChanged = setStyle('--ai-card-width', `${size.width}px`), heightChanged = setStyle('--ai-card-height', size.height === undefined ? '' : `${size.height}px`)
        if (host.hasAttribute('data-sized') !== (size.height !== undefined)) host.toggleAttribute('data-sized', size.height !== undefined)
        // A low card gives its spacing to the text only when that text does not fit: enlarging a short result keeps its look.
        host.toggleAttribute('data-short', (size.height ?? viewport().height - 16) <= 260 && squeezed())
        if (widthChanged || heightChanged) context.reposition()
        const measured = measure(), limits = bounds()
        for (const control of controls) {
            control.button.textContent = text()[control.key]
            const value = measured[control.axis], minimum = control.axis === 'width' ? limits.minWidth : limits.minHeight, maximum = control.axis === 'width' ? limits.maxWidth : limits.maxHeight
            control.button.disabled = !current.active || (control.delta < 0 ? value <= minimum : value >= maximum)
        }
        button.disabled = !current.active; button.setAttribute('aria-label', text().size); button.setAttribute('aria-description', text().help); button.title = text().size
        panel.setAttribute('aria-label', text().size); reset.textContent = text().reset; reset.disabled = !current.active
        readout.textContent = read()
    }
    function release(): void {
        const previous = drag; drag = undefined; host.removeAttribute('data-sizing')
        if (previous) { try { button.releasePointerCapture(previous.id) } catch { /* The native cancellation may have released it. */ } }
    }
    function hidePopover(): void {
        if (panel.matches(':popover-open')) panel.hidePopover()
        panel.removeAttribute('popover')
    }
    function closePanel(restore: boolean): void {
        const owned = panel.contains(activeElement())
        open = false; drawer = false; hidePopover(); panel.hidden = true; button.setAttribute('aria-expanded', 'false')
        if (restore && owned && current.active) button.focus()
        refresh()
    }
    function dismiss(): boolean {
        if (!drag && !open) return false
        suppressClick = drag?.moved ?? suppressClick; release(); closePanel(true); return true
    }
    function step(axis: SizeAxis, delta: number): void {
        if (disposed || !context.current().active || drag) return
        const previous = preferences.get(current.layout), next = stepCardSize(previous, baseSize(), axis, delta, bounds())
        if (next === previous || !context.begin()) return
        preferences.set(current.layout, next); refresh(); feedback.textContent = read()
    }
    function restore(): void {
        if (disposed || !context.current().active || drag) return
        const preference = preferences.get(current.layout)
        if (preference.width === undefined && preference.height === undefined || !context.begin()) return
        preferences.reset(current.layout); refresh(); feedback.textContent = read()
    }
    for (const [axis, delta, key] of [['width', -16, 'decreaseWidth'], ['width', 16, 'increaseWidth'], ['height', -16, 'decreaseHeight'], ['height', 16, 'increaseHeight']] as const) {
        const control = document.createElement('button'); control.type = 'button'; control.className = 'ai-btn'; control.onclick = () => step(axis, delta)
        controls.push({ button: control, axis, delta, key }); steps.append(control)
    }
    const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'ai-btn ai-size-panel__reset'; reset.onclick = restore
    panel.append(readout, steps, reset); slot.replaceChildren(style, button, panel, feedback)
    const down = (event: PointerEvent): void => {
        if (disposed || !context.current().active || drag || !event.isPrimary || event.button !== 0 || isControlClick(event)) return
        try { button.setPointerCapture(event.pointerId); if (!button.hasPointerCapture(event.pointerId)) return } catch { return }
        if (!context.begin()) { button.releasePointerCapture(event.pointerId); return }
        suppressClick = false
        event.preventDefault(); button.focus()
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: baseSize(), moved: false }
        host.setAttribute('data-sizing', '')
    }
    const move = (event: PointerEvent): void => {
        if (drag?.id !== event.pointerId) return
        const delta = { width: event.clientX - drag.x, height: event.clientY - drag.y }
        if (!delta.width && !delta.height && !drag.moved) return
        drag.moved = true; preferences.set(current.layout, dragCardSize(drag.start, delta, bounds())); refresh()
    }
    const up = (event: PointerEvent): void => {
        if (drag?.id !== event.pointerId) return
        suppressClick = drag.moved; release(); refresh(); if (suppressClick) feedback.textContent = read()
    }
    const cancel = (event: PointerEvent): void => { if (drag?.id === event.pointerId) { suppressClick = drag.moved; release() } }
    const click = (event: MouseEvent): void => {
        if (suppressClick && event.detail !== 0) { suppressClick = false; return }
        if (disposed || !context.current().active) return
        if (open) closePanel(true)
        else { open = true; panel.hidden = false; button.setAttribute('aria-expanded', 'true'); refresh() }
    }
    const key = (event: KeyboardEvent): void => {
        const directions: Partial<Record<string, readonly [SizeAxis, number]>> = { ArrowLeft: ['width', -1], ArrowRight: ['width', 1], ArrowUp: ['height', -1], ArrowDown: ['height', 1] }
        const direction = directions[event.key]
        if (!direction && event.key !== 'Home') return
        event.preventDefault(); event.stopPropagation()
        if (direction) step(direction[0], direction[1] * (event.shiftKey ? 64 : 16)); else restore()
    }
    const outside = (event: Event): void => { if (open && !event.composedPath().includes(panel) && !event.composedPath().includes(button)) closePanel(false) }
    const focus = (event: Event): void => { if (open && !event.composedPath().includes(panel) && !event.composedPath().includes(button)) closePanel(false) }
    const externalFocus = (event: Event): void => { if (open && !event.composedPath().includes(host)) closePanel(false) }
    button.addEventListener('pointerdown', down); button.addEventListener('pointermove', move); button.addEventListener('pointerup', up)
    button.addEventListener('pointercancel', cancel); button.addEventListener('lostpointercapture', cancel); button.addEventListener('click', click); button.addEventListener('keydown', key)
    document.addEventListener('pointerdown', externalFocus, true); root.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', externalFocus, true); root.addEventListener('focusin', focus)
    const resize = new ResizeObserver(refresh); resize.observe(host)
    if (header) resize.observe(header)
    window.addEventListener('resize', refresh)
    const observer = new MutationObserver(refresh); observer.observe(host, { attributes: true, attributeFilter: ['data-layout', 'lang', 'data-font-size', 'data-density'] })
    const update = (): void => {
        const next = context.current()
        const interrupted = next.layout !== current.layout || next.task !== current.task || !next.active
        current = next
        if (interrupted) { suppressClick = drag?.moved ?? suppressClick; release(); closePanel(false) } else refresh()
    }
    refresh()
    return {
        update, dismiss, dragging: () => drag !== undefined,
        dispose() {
            if (disposed) return
            disposed = true; release(); hidePopover(); observer.disconnect(); resize.disconnect()
            button.removeEventListener('pointerdown', down); button.removeEventListener('pointermove', move); button.removeEventListener('pointerup', up)
            button.removeEventListener('pointercancel', cancel); button.removeEventListener('lostpointercapture', cancel); button.removeEventListener('click', click); button.removeEventListener('keydown', key)
            document.removeEventListener('pointerdown', externalFocus, true); root.removeEventListener('pointerdown', outside, true)
            document.removeEventListener('focusin', externalFocus, true); root.removeEventListener('focusin', focus)
            window.removeEventListener('resize', refresh)
            for (const control of controls) control.button.onclick = null
            reset.onclick = null
            style.remove(); button.remove(); panel.remove(); feedback.remove()
            host.style.removeProperty('--ai-card-width'); host.style.removeProperty('--ai-card-height'); host.removeAttribute('data-sized'); host.removeAttribute('data-short')
        },
    }
}
