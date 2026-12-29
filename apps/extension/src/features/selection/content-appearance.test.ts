import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentScriptContext } from 'wxt/utils/content-script-context'
import type * as PositionModule from './position-near-rect'
import type { KernelControllerDeps } from './kernel-controller'
import type { SelectionSnapshot } from './selection-snapshot'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'

const wiring = vi.hoisted(() => ({ main: undefined as ((ctx: ContentScriptContext) => Promise<void>) | undefined, deps: undefined as KernelControllerDeps | undefined,
    active: vi.fn(), blur: vi.fn(), close: vi.fn(), restart: vi.fn() }))
const positions = vi.hoisted(() => ({ pending: [] as ((point: { x: number; y: number }) => void)[], rects: [] as unknown[] }))
let host: HTMLElement
let invalidated: (() => void) | undefined
let context: { isInvalid: boolean }
let mounts: number
let documentRegistrations: Parameters<Document['addEventListener']>[]
let windowRegistrations: Parameters<Window['addEventListener']>[]
let intervals: Parameters<typeof window.setInterval>[]

vi.mock('wxt/utils/define-content-script', () => ({ defineContentScript: (definition: { main: (ctx: ContentScriptContext) => Promise<void> }) => { wiring.main = definition.main; return definition } }))
vi.mock('./kernel-controller', () => ({ createKernelController: (deps: KernelControllerDeps) => {
    wiring.deps = deps
    return { openQuickUi: async () => undefined, refreshPolicy: async () => undefined, checkPath: () => false, isEnabled: () => true, inputControls: () => true,
        setPageActive: wiring.active, blur: wiring.blur, closeCards: wiring.close, restart: wiring.restart, dispose: () => deps.trigger.hide() }
} }))
vi.mock('./position-near-rect', async (original) => ({
    ...await original<typeof PositionModule>(),
    positionNearRect: (rect: unknown) => { positions.rects.push(rect); return new Promise<{ x: number; y: number }>((resolve) => { positions.pending.push(resolve) }) },
}))
vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({ createShadowRootUi: async (_ctx: unknown, options: { name: string; onMount: (container: HTMLElement) => unknown }) => {
    host = document.createElement(options.name)
    const shadow = host.attachShadow({ mode: 'open' }), container = document.createElement('div')
    shadow.append(container)
    let mounted = false
    return { shadowHost: host, shadow, get mounted() { return mounted }, mount: () => { mounts += 1; document.body.append(host); mounted = true; options.onMount(container) }, remove: () => { mounted = false; host.remove(); container.replaceChildren() } }
} }))
import '../../../entrypoints/content'

function snapshot(text: string): SelectionSnapshot {
    return { text, capturedAt: 1, rect: { left: 10, right: 110, top: 20, bottom: 40, width: 100, height: 20 } }
}
const defaults = { fontSize: 'default', density: 'comfortable', accentColor: null } as const
const large = { fontSize: 'large', density: 'compact', accentColor: '#ffff00' } as const
const position = () => [host.style.getPropertyValue('--limid-x'), host.style.getPropertyValue('--limid-y')]
async function answer(index: number, x: number, y: number) { positions.pending[index]!({ x, y }); await Promise.resolve() }

beforeEach(async () => {
    positions.pending = []; positions.rects = []; mounts = 0
    wiring.active.mockClear(); wiring.blur.mockClear(); wiring.close.mockClear(); wiring.restart.mockClear()
    documentRegistrations = vi.spyOn(document, 'addEventListener').mock.calls
    windowRegistrations = vi.spyOn(window, 'addEventListener').mock.calls
    intervals = vi.spyOn(window, 'setInterval').mock.calls
    context = { isInvalid: false }
    vi.stubGlobal('chrome', { runtime: { id: 'ext', sendMessage: async () => undefined, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } } })
    const ctx = { ...context, onInvalidated: (listener: () => void) => { invalidated = listener; return () => undefined } }
    context = ctx
    await wiring.main!(ctx as unknown as ContentScriptContext)
})
afterEach(async () => {
    context.isInvalid = true
    invalidated?.()
    for (const resolve of positions.pending) resolve({ x: 900, y: 900 })
    await Promise.resolve()
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('actual content entry owns visible trigger positioning', () => {
    it('recalculates the visible selection after applying font values and rejects older coordinates', async () => {
        const selected = snapshot('Current.')
        wiring.deps!.trigger.setAppearance('light', 'en', defaults)
        wiring.deps!.trigger.show(selected)
        wiring.deps!.trigger.setAppearance('dark', 'zh-CN', large)
        expect(positions.pending).toHaveLength(2)
        expect(positions.rects).toEqual([selected.rect, selected.rect])
        expect(host.dataset.fontSize).toBe('large')
        expect(host.dataset.density).toBe('compact')
        expect(host.lang).toBe('zh-CN')
        await answer(1, 20, 30)
        await answer(0, 80, 90)
        expect(position()).toEqual(['20px', '30px'])
        expect(mounts).toBe(1)
    })
    it('drops a prior selection position when a new selection owns the same mounted trigger', async () => {
        wiring.deps!.trigger.show(snapshot('Old.'))
        wiring.deps!.trigger.show(snapshot('New.'))
        await answer(1, 100, 120)
        await answer(0, 500, 600)
        expect(position()).toEqual(['100px', '120px'])
        expect(mounts).toBe(1)
    })
    it('never remounts a hidden trigger and rejects its old coordinates even after a later show', async () => {
        wiring.deps!.trigger.show(snapshot('Old.'))
        wiring.deps!.trigger.hide()
        wiring.deps!.trigger.setAppearance('dark', 'en', large)
        expect(host.isConnected).toBe(false)
        expect(mounts).toBe(1)
        expect(positions.pending).toHaveLength(1)
        wiring.deps!.trigger.show(snapshot('New.'))
        await answer(0, 600, 700)
        expect(position()).toEqual(['', ''])
        await answer(1, 40, 50)
        expect(position()).toEqual(['40px', '50px'])
        expect(mounts).toBe(2)
    })
    it('retires positioning at context invalidation and ignores later show calls', async () => {
        wiring.deps!.trigger.show(snapshot('Current.'))
        context.isInvalid = true
        invalidated!()
        await answer(0, 400, 500)
        wiring.deps!.trigger.show(snapshot('Late.'))
        expect(position()).toEqual(['', ''])
        expect(host.isConnected).toBe(false)
        expect(mounts).toBe(1)
    })
    it('routes activity and page retirement after listeners are cleared during the initial policy wait', () => {
        // Browser document.open clears these listeners but keeps the realm and pending policy promise.
        for (const [type, listener, options] of [...documentRegistrations]) document.removeEventListener(type, listener, options)
        for (const [type, listener, options] of [...windowRegistrations]) window.removeEventListener(type, listener, options)
        const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
        wiring.deps!.onPolicyApplied!(failOpenSitePolicy())
        expect(wiring.active.mock.calls).toEqual([[false]])
        focus.mockReturnValue(true)
        window.dispatchEvent(new Event('focus'))
        expect(wiring.active.mock.calls).toEqual([[false], [true]])
        window.dispatchEvent(new Event('blur'))
        expect(wiring.blur).toHaveBeenCalledTimes(1)
        wiring.active.mockClear()
        wiring.deps!.onPolicyApplied!(failOpenSitePolicy())
        expect(wiring.active).not.toHaveBeenCalled()
        window.dispatchEvent(new Event('pagehide'))
        expect(wiring.close).toHaveBeenCalledTimes(1)
        window.dispatchEvent(new Event('blur'))
        expect(wiring.blur).toHaveBeenCalledTimes(2)
    })
    it('listens again and starts over once when the page replaced its whole content without a new address', () => {
        const check = intervals[0]![0] as () => void, original = document.documentElement
        check(); expect(wiring.restart).not.toHaveBeenCalled()
        for (const [type, listener, options] of [...documentRegistrations]) document.removeEventListener(type, listener, options)
        for (const [type, listener, options] of [...windowRegistrations]) window.removeEventListener(type, listener, options)
        const replacement = document.createElement('html'); replacement.append(document.createElement('body'))
        original.replaceWith(replacement)
        try {
            window.dispatchEvent(new Event('blur')); expect(wiring.blur).not.toHaveBeenCalled()
            check(); check()
            expect(wiring.restart).toHaveBeenCalledTimes(1)
            window.dispatchEvent(new Event('blur')); expect(wiring.blur).toHaveBeenCalledTimes(1)
        } finally { replacement.replaceWith(original) }
    })
    it('cannot reconnect a disposed entry from a late policy callback', () => {
        context.isInvalid = true
        invalidated!()
        const registrations = windowRegistrations.length + documentRegistrations.length
        wiring.deps!.onPolicyApplied!(failOpenSitePolicy())
        expect(windowRegistrations.length + documentRegistrations.length).toBe(registrations)
        window.dispatchEvent(new Event('focus'))
        window.dispatchEvent(new Event('pagehide'))
        expect(wiring.active).not.toHaveBeenCalled()
        expect(wiring.close).not.toHaveBeenCalled()
    })
})
