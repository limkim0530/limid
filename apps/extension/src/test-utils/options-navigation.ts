import { choosePageControl } from './page-controls'
import { act } from 'react'
import type { GeneralGroup } from '../features/settings/general-groups'

export const isVisibleOptionsNode = (node: Element): boolean => node.closest('[hidden], [inert]') === null

export type NativeOptionsControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement
export function nativeOptionsName(control: NativeOptionsControl): string {
    return control.getAttribute('aria-label') ?? Array.from(control.labels ?? [], label => label.textContent ?? '').join('')
}
/** Resolve real label associations and the checked native radio in a named group. */
export function nativeOptionsControl(root: ParentNode, name: string): NativeOptionsControl | undefined {
    return Array.from(root.querySelectorAll<NativeOptionsControl>('input, select:not([aria-hidden="true"]), textarea, button[role="combobox"]')).find(control => isVisibleOptionsNode(control)
        && (nativeOptionsName(control) === name || (control.getAttribute('aria-label') === null && nativeOptionsName(control).startsWith(name)) || (control instanceof HTMLInputElement && control.type === 'radio' && control.checked
            && control.closest('[role="radiogroup"]')?.getAttribute('aria-label') === name)))
}
export function changeNativeOptionsChoice(control: NativeOptionsControl, value: string): void {
    if (control instanceof HTMLButtonElement) { choosePageControl(control, value); return }
    if (control instanceof HTMLInputElement && control.type === 'radio') {
        const next = Array.from(control.closest('[role="radiogroup"]')?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? []).find(input => input.value === value)
        if (!next) throw new Error('Missing native radio value: ' + value)
        next.click()
        return
    }
    const prototype = control instanceof HTMLInputElement ? HTMLInputElement.prototype : control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(control, value)
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

/** jsdom must navigate the actual visible host before a test accesses its controls. */
export async function chooseGeneralGroup(element: HTMLElement, group: GeneralGroup): Promise<void> {
    const button = element.querySelector<HTMLButtonElement>(`.settings-nav-wide [data-settings-destination="${group}"]`)
    if (!button) throw new Error('Missing Settings navigation: ' + group)
    if (button.getAttribute('aria-current') !== 'page') await act(async () => { button.focus(); button.click() })
    const panel = element.querySelector(`[data-general-panel="${group}"]`)
    if (!panel || !isVisibleOptionsNode(panel)) throw new Error('Settings navigation did not expose ' + group)
}
