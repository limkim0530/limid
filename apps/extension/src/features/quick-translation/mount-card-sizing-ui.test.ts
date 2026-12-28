import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest'
import type { CardSizingContext, CardSizingUiHandle } from './card-sizing-ui-api'
import { mountCardSizingUi } from './mount-card-sizing-ui'

let host: HTMLElement, slot: HTMLElement, shadow: ShadowRoot, button: HTMLButtonElement, handle: CardSizingUiHandle
let current: ReturnType<CardSizingContext['current']>, moving: boolean
let begin: Mock<() => boolean>, reposition: Mock<() => void>
let hasCapture: Mock<(id: number) => boolean>, headerBox: MockInstance<() => DOMRect>, hostBox: MockInstance<() => DOMRect>
let capture: Set<number>, observations: { refresh: () => void; disconnect: ReturnType<typeof vi.fn> }[]

function pointer(type: string, init: { id?: number; primary?: boolean; button?: number; x?: number; y?: number } = {}, target: HTMLElement = button): MouseEvent {
    const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button: init.button ?? 0, clientX: init.x ?? 20, clientY: init.y ?? 20 })
    Object.defineProperties(event, { pointerId: { value: init.id ?? 1 }, isPrimary: { value: init.primary ?? true } })
    target.dispatchEvent(event)
    return event
}

function key(value: string, shiftKey = false): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, composed: true, cancelable: true })
    button.dispatchEvent(event)
    return event
}

const width = () => host.style.getPropertyValue('--ai-card-width')
const height = () => host.style.getPropertyValue('--ai-card-height')
const panel = () => slot.querySelector<HTMLDivElement>('.ai-size-panel')!
const control = (name: string) => [...panel().querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === name)!

beforeEach(() => {
    moving = false; observations = []
    current = { layout: 'standard', locale: 'en', active: true, task: {} }
    vi.stubGlobal('innerWidth', 1024); vi.stubGlobal('innerHeight', 768)
    vi.stubGlobal('ResizeObserver', class {
        refresh: () => void; disconnect = vi.fn()
        constructor(refresh: () => void) { this.refresh = refresh; observations.push(this) }
        observe(): void { /* The tests explicitly deliver observed geometry changes. */ }
    })
    host = document.createElement('limid-quick-ui'); shadow = host.attachShadow({ mode: 'closed' })
    shadow.innerHTML = '<div class="ai-card"><div class="ai-card__header"></div><div class="ai-card__body"><div class="ai-card__result" style="line-height:25px"></div></div><div class="ai-card__sizing"></div></div>'
    slot = shadow.querySelector('.ai-card__sizing')!; document.body.append(host)
    hostBox = vi.spyOn(host, 'getBoundingClientRect').mockImplementation(() => new DOMRect(100, 100, Number.parseFloat(width()) || 360, Number.parseFloat(height()) || 220))
    headerBox = vi.spyOn(shadow.querySelector('.ai-card__header')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 360, 44))
    begin = vi.fn(() => !moving); reposition = vi.fn()
    handle = mountCardSizingUi(slot, { host, current: () => current, begin, reposition })
    button = slot.querySelector<HTMLButtonElement>('.ai-card__size')!; capture = new Set()
    hasCapture = vi.fn((id: number) => capture.has(id))
    Object.assign(button, {
        setPointerCapture: vi.fn((id: number) => capture.add(id)), hasPointerCapture: hasCapture,
        releasePointerCapture: vi.fn((id: number) => capture.delete(id)),
    })
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(400, 285, 32, 32))
})

afterEach(() => { handle.dispose(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('native sizing controls', () => {
    it('changes one axis with the entry keys and restores automatic height with Home', () => {
        expect(key('ArrowRight').defaultPrevented).toBe(true)
        expect(width()).toBe('376px'); expect(height()).toBe('')
        key('ArrowUp'); expect(height()).toBe('204px')
        key('ArrowDown', true); expect(height()).toBe('268px')
        key('Home'); expect(width()).toBe('360px'); expect(height()).toBe(''); expect(host.hasAttribute('data-sized')).toBe(false)
        expect(slot.querySelector('[role=status]')?.textContent).toContain('Width 360')
    })

    it('shares one nonmodal panel with click and keyboard, and preserves focus ownership on dismissal', () => {
        button.focus(); button.click(); expect(panel().hidden).toBe(false)
        pointer('pointerdown', {}, control('Increase width')); expect(panel().hidden).toBe(false)
        control('Increase width').click(); expect(width()).toBe('376px'); expect(height()).toBe('')
        control('Increase height').click(); expect(height()).toBe('236px')
        control('Decrease width').click(); expect(width()).toBe('360px')
        control('Decrease height').click(); expect(height()).toBe('220px')
        control('Restore default size').click(); expect(height()).toBe('')
        control('Increase height').focus(); expect(handle.dismiss()).toBe(true)
        expect(shadow.activeElement).toBe(button); expect(panel().hidden).toBe(true); expect(handle.dismiss()).toBe(false)
        button.click(); const outside = document.createElement('input'); document.body.append(outside); outside.focus()
        expect(panel().hidden).toBe(true); expect(document.activeElement).toBe(outside)
        button.click(); control('Increase width').focus(); current = { ...current, task: {} }; handle.update()
        expect(panel().hidden).toBe(true); expect(shadow.activeElement).toBe(control('Increase width'))
    })

    it('requires a captured primary pointer, excludes an existing move, and ignores other pointers', () => {
        pointer('pointerdown', { primary: false }); pointer('pointerdown', { button: 2 })
        expect(handle.dragging()).toBe(false); expect(begin).not.toHaveBeenCalled()
        hasCapture.mockReturnValueOnce(false)
        pointer('pointerdown'); expect(handle.dragging()).toBe(false); expect(begin).not.toHaveBeenCalled()
        moving = true; pointer('pointerdown'); expect(handle.dragging()).toBe(false); expect(capture.size).toBe(0)
        moving = false; pointer('pointerdown'); expect(handle.dragging()).toBe(true)
        pointer('pointermove', { id: 2, x: 100 }); pointer('pointerup', { id: 2 }); expect(width()).toBe('360px'); expect(handle.dragging()).toBe(true)
        pointer('pointermove', { x: 2000, y: -2000 }); expect(width()).toBe('1008px'); expect(height()).toBe('156px')
        pointer('pointermove', { x: 40, y: 52 }); expect(width()).toBe('380px'); expect(height()).toBe('252px')
        pointer('pointerup'); expect(handle.dragging()).toBe(false); expect(capture.size).toBe(0)
        pointer('pointerdown', { primary: false, id: 2 })
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); expect(panel().hidden).toBe(true)
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); expect(panel().hidden).toBe(false)
    })

    it.each(['pointercancel', 'lostpointercapture', 'task', 'layout', 'inactive', 'escape'] as const)('rejects old pointer events after %s and keeps the last legal preference', reason => {
        pointer('pointerdown'); pointer('pointermove', { x: 40, y: 52 })
        if (reason === 'task') current = { ...current, task: {} }
        else if (reason === 'layout') current = { ...current, layout: 'compact' }
        else if (reason === 'inactive') current = { ...current, active: false }
        if (reason === 'escape') expect(handle.dismiss()).toBe(true)
        else if (reason === 'pointercancel' || reason === 'lostpointercapture') pointer(reason)
        else handle.update()
        expect(handle.dragging()).toBe(false); expect(capture.size).toBe(0)
        const heldWidth = width(), heldHeight = height()
        pointer('pointermove', { x: 300, y: 300 }); pointer('pointerup'); expect(width()).toBe(heldWidth); expect(height()).toBe(heldHeight)
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); expect(panel().hidden).toBe(true)
        current = { ...current, layout: 'standard', active: true }; handle.update()
        expect(width()).toBe('380px'); expect(height()).toBe('252px')
    })

    it('restores preferences on viewport growth without repeatedly writing equal geometry', () => {
        key('ArrowRight', true); key('ArrowDown', true)
        expect(width()).toBe('424px'); expect(height()).toBe('284px')
        vi.stubGlobal('innerWidth', 320); vi.stubGlobal('innerHeight', 240); window.dispatchEvent(new Event('resize'))
        expect(width()).toBe('304px'); expect(height()).toBe('224px')
        vi.stubGlobal('innerWidth', 1024); vi.stubGlobal('innerHeight', 768); window.dispatchEvent(new Event('resize'))
        expect(width()).toBe('424px'); expect(height()).toBe('284px')
        const count = reposition.mock.calls.length
        for (let i = 0; i < 5; i++) observations.forEach(observer => observer.refresh())
        expect(reposition).toHaveBeenCalledTimes(count)
        current = { ...current, locale: 'zh-CN' }; handle.update(); expect(button.getAttribute('aria-label')).toBe('调整卡片大小')
    })

    it('releases its capture, observers and styles on disposal', () => {
        pointer('pointerdown'); pointer('pointermove', { x: 40, y: 52 }); handle.dispose()
        expect(capture.size).toBe(0); expect(slot.children).toHaveLength(0); expect(height()).toBe(''); expect(width()).toBe('')
        expect(host.hasAttribute('data-sizing')).toBe(false); expect(observations.every(observer => observer.disconnect.mock.calls.length === 1)).toBe(true)
        pointer('pointermove', { x: 300, y: 300 }); key('ArrowRight'); expect(width()).toBe('')
    })

    it('responds to a taller header inside a closed root while keeping the preferred minimum height', () => {
        for (let i = 0; i < 8; i++) key('ArrowUp')
        expect(height()).toBe('156px'); expect(host.shadowRoot).toBeNull()
        headerBox.mockReturnValue(new DOMRect(100, 100, 360, 100))
        observations.forEach(observer => observer.refresh()); expect(height()).toBe('156px')
        headerBox.mockReturnValue(new DOMRect(100, 100, 360, 140))
        observations.forEach(observer => observer.refresh()); expect(height()).toBe('167px')
        headerBox.mockReturnValue(new DOMRect(100, 100, 360, 44))
        observations.forEach(observer => observer.refresh()); expect(height()).toBe('156px')
    })

    it('adds the site model line to the minimum height only while the card shows it', () => {
        for (let i = 0; i < 8; i++) key('ArrowUp')
        expect(height()).toBe('156px')
        const note = document.createElement('p'); note.className = 'ai-card__site-model'
        vi.spyOn(note, 'getBoundingClientRect').mockReturnValue(new DOMRect(116, 200, 328, 19.5))
        shadow.querySelector('.ai-card__body')!.append(note)
        observations.forEach(observer => observer.refresh()); expect(height()).toBe('175.5px')
        key('ArrowUp'); expect(height()).toBe('175.5px')
        note.remove()
        observations.forEach(observer => observer.refresh()); expect(height()).toBe('156px')
    })

    it('tightens a low card only while its text does not fit', () => {
        const reading = document.createElement('div'); reading.className = 'ai-card__reading'
        let text = 20
        Object.defineProperties(reading, { scrollHeight: { get: () => text }, clientHeight: { get: () => Number.parseFloat(height()) - 150 } })
        shadow.querySelector('.ai-card__body')!.append(reading)
        pointer('pointerdown'); pointer('pointermove', { y: 24 }); expect(height()).toBe('224px'); expect(host.hasAttribute('data-short')).toBe(false)
        pointer('pointermove', { y: -40 }); expect(height()).toBe('160px'); expect(host.hasAttribute('data-short')).toBe(true)
        pointer('pointermove', { y: 24 }); expect(host.hasAttribute('data-short')).toBe(false); pointer('pointerup')
        // A longer result arrives in the same card.
        text = 400; observations.forEach(observer => observer.refresh()); expect(host.hasAttribute('data-short')).toBe(true)
        key('ArrowDown', true); expect(height()).toBe('288px'); expect(host.hasAttribute('data-short')).toBe(false)
    })

    it('does not claim position for a boundary key or resetting an unmodified card', () => {
        hostBox.mockReturnValue(new DOMRect(100, 100, 360, 100))
        begin.mockClear(); key('ArrowUp'); key('Home')
        expect(begin).not.toHaveBeenCalled(); expect(height()).toBe('')
    })
})
