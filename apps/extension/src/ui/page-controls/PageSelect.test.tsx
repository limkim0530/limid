import { act, createRef, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PageSelect, type PageSelectProps } from './PageSelect'

let root: Root, element: HTMLDivElement
const change = vi.fn()
const options = [{ value: 'a', label: 'Alpha' }, { value: '', label: 'No default' }, { value: 'v:值', label: 'Unicode prefix' }, { value: '["提供方","model"]', label: 'Combined identity' }]
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.stubGlobal('ResizeObserver', class { observe() { /* No layout in jsdom. */ } unobserve() { /* No layout in jsdom. */ } disconnect() { /* No layout in jsdom. */ } })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    change.mockReset()
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { vi.useRealTimers(); await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const control = () => element.querySelector<HTMLButtonElement>('[role="combobox"]')!
const menu = () => element.querySelector<HTMLElement>('[role="listbox"]')
const item = (value: string) => Array.from(menu()!.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.dataset.value === value)!
async function render(props: Partial<PageSelectProps> = {}, fieldsetDisabled = false, hidden = false) {
    await act(async () => root.render(<StrictMode><div className="ui-controls"><button className="outside">Outside</button><section hidden={hidden}>
        <fieldset disabled={fieldsetDisabled}><PageSelect value="a" label="Choice" placeholder="Unavailable" options={options} onChange={change} {...props} /></fieldset>
    </section></div></StrictMode>))
}
async function open() { await act(async () => { control().focus(); control().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) }) }
async function choose(value: string) { await act(async () => item(value).click()) }

describe('PageSelect business values and menu lifetime', () => {
    it('returns legal empty, prefixed Unicode and combined values exactly once', async () => {
        for (const value of ['', 'v:值', '["提供方","model"]']) {
            await render(); await open(); await choose(value)
            expect(change).toHaveBeenLastCalledWith(value)
            await render({ value }); expect(control().title).toBe(options.find(option => option.value === value)!.label)
        }
        expect(change).toHaveBeenCalledTimes(3)
    })
    it('deduplicates by first business identity across groups and never repairs a missing value', async () => {
        await render({ value: 'missing', options: [{ label: 'Group', options: [{ value: 'a', label: 'First' }, { value: 'b', label: 'Beta', disabled: true }] }, { value: 'a', label: 'Duplicate' }] })
        expect(control().textContent).toBe('Unavailable'); expect(change).not.toHaveBeenCalled()
        await open()
        expect(menu()!.querySelectorAll('[role="option"]')).toHaveLength(2)
        expect(item('a').textContent).toBe('First'); expect(item('b').getAttribute('aria-disabled')).toBe('true')
        await choose('b'); expect(change).not.toHaveBeenCalled()
        await choose('a'); expect(change).toHaveBeenCalledExactlyOnceWith('a')
    })
    it('cancels and reselects the current value without a business callback', async () => {
        await render(); await open()
        await act(async () => menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
        expect(menu()).toBeNull(); expect(change).not.toHaveBeenCalled()
        await vi.waitFor(() => expect(document.activeElement).toBe(control()))
        expect(element.querySelector('section')?.hasAttribute('inert')).toBe(false)
        await open(); await choose('a'); expect(change).not.toHaveBeenCalled()
    })
    it('keeps fresh equivalent choices open and invokes the latest valid callback', async () => {
        await render({ scope: 'owner' }); await open()
        const latest = vi.fn()
        await render({ scope: 'owner', options: options.map(option => ({ ...option })), onChange: latest })
        expect(menu()).not.toBeNull()
        await choose('v:值'); expect(latest).toHaveBeenCalledExactlyOnceWith('v:值'); expect(change).not.toHaveBeenCalled()
    })
    it('does not steal a newer visible focus when the closed menu restores focus later', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        await render(); await open()
        await act(async () => menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
        expect(menu()).toBeNull()
        const outside = element.querySelector<HTMLButtonElement>('.outside')!
        await act(async () => outside.focus())
        expect(document.activeElement).toBe(outside)
        await act(async () => vi.runOnlyPendingTimers())
        expect(document.activeElement).toBe(outside)
        expect(change).not.toHaveBeenCalled()
    })
    it.each(['owner', 'choices', 'disabled'] as const)('retires old items on %s changes', async kind => {
        await render({ scope: 'old' }); await open()
        const old = item('v:值')
        await render(kind === 'owner' ? { scope: 'new' } : kind === 'choices' ? { scope: 'old', options: options.slice(0, 2) } : { scope: 'old', disabled: true })
        expect(menu()).toBeNull()
        await act(async () => old.click())
        expect(change).not.toHaveBeenCalled()
    })
    it('checks inherited fieldset locking at submission before its observer runs', async () => {
        await render(); await open()
        const old = item('v:值')
        await act(async () => { element.querySelector('fieldset')!.disabled = true; old.click() })
        expect(change).not.toHaveBeenCalled(); expect(menu()).toBeNull()
        expect(control().matches(':disabled')).toBe(true)
    })
    it('rejects same-tick scope departure and closes hidden content without restoring its trigger', async () => {
        let current = true
        await render({ canStart: () => current }); await open()
        await act(async () => { current = false; item('v:值').click() })
        expect(change).not.toHaveBeenCalled()
        const outside = element.querySelector<HTMLButtonElement>('.outside')!
        await act(async () => outside.focus())
        await render({ canStart: () => current }, false, true)
        expect(menu()).toBeNull(); expect(document.activeElement).toBe(outside)
    })
    it('restores only its own background inert state and does not treat it as a business lock', async () => {
        await render()
        const outside = element.querySelector<HTMLButtonElement>('.outside')!
        outside.setAttribute('inert', '')
        await open()
        await vi.waitFor(() => expect(element.querySelector('section')?.hasAttribute('inert')).toBe(true))
        await choose('')
        expect(change).toHaveBeenCalledExactlyOnceWith('')
        expect(element.querySelector('section')?.hasAttribute('inert')).toBe(false)
        expect(outside.hasAttribute('inert')).toBe(true)
    })
    it('rejects a still-connected option when an external inert lock takes effect', async () => {
        await render(); await open()
        const old = item('v:值')
        await act(async () => {
            element.querySelector('.ui-controls')!.setAttribute('inert', '')
            old.click()
        })
        expect(change).not.toHaveBeenCalled(); expect(menu()).toBeNull()
        expect(element.querySelector('.ui-controls')!.hasAttribute('inert')).toBe(true)
        expect(element.querySelector('section')!.hasAttribute('inert')).toBe(false)
    })
    it('rejects a still-connected option when the acquired inert state is externally replaced', async () => {
        await render(); await open()
        const old = item('v:值'), section = element.querySelector('section')!
        expect(section.getAttribute('inert')).toBe('')
        await act(async () => { section.setAttribute('inert', 'external-lock'); old.click() })
        expect(change).not.toHaveBeenCalled(); expect(menu()).toBeNull()
        expect(section.getAttribute('inert')).toBe('external-lock')
    })
    it('forwards the actual button and disables an empty selection set', async () => {
        const ref = createRef<HTMLButtonElement>()
        await act(async () => root.render(<div className="ui-controls"><PageSelect ref={ref} label="Empty" value="missing" options={[]} placeholder="No options" onChange={change} /></div>))
        expect(ref.current).toBe(control()); expect(control().disabled).toBe(true); expect(control().title).toBe('No options')
    })
})
