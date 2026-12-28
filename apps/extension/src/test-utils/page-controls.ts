import { act } from 'react'
import { flushSync } from 'react-dom'

/** jsdom supplies events, but not the geometry-only browser methods Radix calls. */
export function preparePageSelectDom(): void {
    for (const method of ['scrollIntoView', 'setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'] as const) {
        if (!(method in HTMLElement.prototype)) Object.defineProperty(HTMLElement.prototype, method, { configurable: true, value: () => method === 'hasPointerCapture' ? false : undefined })
    }
    if (typeof ResizeObserver === 'undefined') Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true, value: class { observe() { /* No layout in jsdom. */ } unobserve() { /* No layout in jsdom. */ } disconnect() { /* No layout in jsdom. */ } },
    })
}
function openPageControl(control: Element): HTMLElement | null {
    if (!(control instanceof HTMLButtonElement)) throw new Error('Expected a PageSelect button')
    preparePageSelectDom()
    if (control.getAttribute('aria-expanded') !== 'true') flushSync(() => {
        control.focus()
        control.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    return control.ownerDocument.getElementById(control.getAttribute('aria-controls') ?? '')
}

/** Exercise the real trigger and item; a blocked control remains inert. */
export function choosePageControl(control: Element, value: string): void {
    const menu = openPageControl(control)
    if (!menu && control.getAttribute('aria-expanded') !== 'true') return
    const option = Array.from(menu?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).find(node => node.dataset.value === value)
    if (!option) throw new Error('Missing PageSelect item: ' + value)
    flushSync(() => option.click())
}
export function readPageControlChoices(control: HTMLButtonElement): { value: string; label: string }[] {
    let choices: { value: string; label: string }[] = []
    act(() => {
        const menu = openPageControl(control)
        if (!menu) throw new Error('Missing open PageSelect')
        choices = Array.from(menu.querySelectorAll<HTMLElement>('[role="option"]'), item => ({ value: item.dataset.value ?? '', label: item.textContent ?? '' }))
        flushSync(() => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    })
    return choices
}
export function readPageControlOptions(control: HTMLButtonElement): string[] { return readPageControlChoices(control).map(choice => choice.label) }
