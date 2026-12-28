import { computePosition, autoUpdate, type ComputePositionConfig, type ComputePositionReturn } from '@floating-ui/dom'
import { act, StrictMode, useLayoutEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { observeInputModality } from '../../ui/input-modality'
import { PanelPopover } from './PanelPopover'

vi.mock('@floating-ui/dom', () => ({
    computePosition: vi.fn(), autoUpdate: vi.fn(),
    offset: vi.fn(() => ({ name: 'offset' })), flip: vi.fn(() => ({ name: 'flip' })), shift: vi.fn(() => ({ name: 'shift' })),
    size: vi.fn((options: unknown) => ({ name: 'size', options })),
}))

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
}
let root: Root, element: HTMLDivElement
let attempts: { pending: ReturnType<typeof deferred<ComputePositionReturn>>; options: Partial<ComputePositionConfig> }[]
let updates: (() => void)[], cleanups: ReturnType<typeof vi.fn>[]
const changed = vi.fn()
function Host({ disabled = false }: { disabled?: boolean }) {
    const [open, setOpen] = useState(false)
    const surface = useRef<HTMLElement>(null), overlay = useRef<HTMLDivElement>(null), boundary = useRef<HTMLElement>(null), fallback = useRef<HTMLElement>(null)
    useLayoutEffect(() => { if (surface.current) return observeInputModality(surface.current) }, [])
    return <main ref={surface} className="ui-controls"><input className="outside" defaultValue="Original stays intact" />
        <nav ref={fallback} tabIndex={-1} />
        <div ref={overlay} className="workspace-overlay" />
        <section ref={boundary}><PanelPopover open={open} disabled={disabled} onOpenChange={next => { changed(next); setOpen(next) }}
            title="Task options" closeLabel="Close task options" triggerLabel="Open task options" triggerClassName="trigger" triggerContent="Task"
            placement="bottom-start" overlay={overlay} boundary={boundary} fallbackFocus={fallback} footer={<button>Manage providers</button>}>
            <label>Action<select defaultValue="translate"><option value="translate">Translate</option><option value="polish">Polish</option></select></label>
        </PanelPopover></section>
    </main>
}
beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    attempts = []; updates = []; cleanups = []
    vi.mocked(computePosition).mockImplementation((_anchor, _layer, options = {}) => {
        const pending = deferred<ComputePositionReturn>(); attempts.push({ pending, options }); return pending.promise
    })
    vi.mocked(autoUpdate).mockImplementation((_anchor, _layer, update) => {
        const cleanup = vi.fn(); updates.push(update); cleanups.push(cleanup); update(); return cleanup
    })
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks() })
const trigger = () => element.querySelector<HTMLButtonElement>('.trigger')!
const layer = () => element.querySelector<HTMLDivElement>('[role="dialog"]')!
const outside = () => element.querySelector<HTMLInputElement>('.outside')!
const render = async (disabled = false, strict = false) => { await act(async () => root.render(strict ? <StrictMode><Host disabled={disabled} /></StrictMode> : <Host disabled={disabled} />)) }
const toggle = async () => { await act(async () => trigger().click()) }
const settle = async (index: number, x = 14, y = 200) => {
    await act(async () => attempts[index]!.pending.resolve({ x, y, placement: 'bottom-start', strategy: 'fixed', middlewareData: {} }))
}
function resize(index: number, width: number, height: number) {
    const middleware = attempts[index]!.options.middleware?.find(item => item && item.name === 'size')
    if (!middleware) throw new Error('Missing size middleware')
    ;(middleware.options as { apply: (dimensions: { availableWidth: number; availableHeight: number }) => void }).apply({ availableWidth: width, availableHeight: height })
}
function escape(composing = false) {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: composing })
    layer().querySelector('select')!.dispatchEvent(event); return event
}

describe('Panel popover position and focus lifetime', () => {
    it('starts genuinely hidden and observes only an opened layer', async () => {
        await render()
        expect(layer().hidden).toBe(true); expect(trigger().getAttribute('aria-expanded')).toBe('false')
        expect(autoUpdate).not.toHaveBeenCalled()
        await toggle(); await settle(0)
        expect(layer().hidden).toBe(false); expect(layer().style.visibility).toBe('visible')
        expect(layer().getAttribute('aria-modal')).toBeNull()
        expect(layer().closest('.workspace-overlay')).not.toBeNull()
        await toggle(); expect(cleanups[0]).toHaveBeenCalledTimes(1); expect(layer().hidden).toBe(true)
    })
    it('rejects old coordinates and middleware writes after close and reopen', async () => {
        await render(); await toggle(); await toggle(); await toggle()
        const computations = attempts.length, changes = changed.mock.calls.length
        await act(async () => updates[0]!())
        expect(attempts).toHaveLength(computations)
        expect(changed).toHaveBeenCalledTimes(changes)
        expect(layer().hidden).toBe(false)
        resize(1, 230, 260); await settle(1, 20, 130)
        const current = layer().style.cssText
        resize(0, 500, 900); await settle(0, 999, 999)
        expect(layer().style.cssText).toBe(current)
        expect(cleanups[0]).toHaveBeenCalledTimes(1)
    })
    it('uses only the latest recalculation within the same opening', async () => {
        await render(); await toggle()
        await act(async () => updates[0]!())
        resize(1, 210, 190); await settle(1, 25, 180)
        resize(0, 999, 999); await settle(0, 999, 999)
        expect(layer().style.left).toBe('25px'); expect(layer().style.maxHeight).toBe('190px')
    })
    it('keeps portal fields inside and closes on moved focus without stealing it', async () => {
        await render(); await toggle(); await settle(0)
        await act(async () => {
            layer().querySelector('select')!.focus()
            layer().querySelector('select')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }))
        })
        expect(layer().hidden).toBe(false)
        await act(async () => outside().focus())
        expect(layer().hidden).toBe(true); expect(document.activeElement).toBe(outside())
        expect(outside().value).toBe('Original stays intact')
    })
    it('enters the first field on keyboard open and returns Escape to its trigger', async () => {
        await render()
        await act(async () => { trigger().focus(); trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); trigger().click() })
        await settle(0)
        expect(document.activeElement).toBe(layer().querySelector('select'))
        await act(async () => { expect(escape().defaultPrevented).toBe(true) })
        expect(document.activeElement).toBe(trigger()); expect(layer().hidden).toBe(true)
    })
    it('leaves a composing Escape alone and uses the fallback only for its owned focus', async () => {
        await render(); await toggle(); await settle(0)
        await act(async () => layer().querySelector('select')!.focus())
        await act(async () => { expect(escape(true).defaultPrevented).toBe(false) })
        expect(layer().hidden).toBe(false)
        await render(true)
        await act(async () => { escape() })
        expect(document.activeElement).toBe(element.querySelector('nav'))
    })
    it('cleans StrictMode observers and document listeners before a late completion', async () => {
        await render(false, true); await toggle()
        const old = layer(), before = changed.mock.calls.length
        await act(async () => root.render(<></>))
        expect(cleanups[0]).toHaveBeenCalledTimes(1)
        document.dispatchEvent(new Event('pointerdown', { bubbles: true })); document.dispatchEvent(new Event('focusin'))
        await settle(0, 999, 999)
        expect(changed).toHaveBeenCalledTimes(before); expect(old.style.left).not.toBe('999px')
    })
})
