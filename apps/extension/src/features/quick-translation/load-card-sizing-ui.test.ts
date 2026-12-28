import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import type { CardSizingContext, CardSizingUiApi, CardSizingUiHandle } from './card-sizing-ui-api'
import { connectCardSizing } from './load-card-sizing-ui'

const load = vi.hoisted(() => vi.fn<() => Promise<CardSizingUiApi>>())
vi.mock('../markdown/renderers/load-renderer', () => ({ timedUiLoader: () => load }))
let slot: HTMLElement, context: CardSizingContext, current: ReturnType<CardSizingContext['current']>, mounted: CardSizingUiHandle, api: CardSizingUiApi
let mount: Mock<CardSizingUiApi['mount']>, update: Mock<() => void>, dispose: Mock<() => void>
const deferred = () => {
    let resolve!: (value: CardSizingUiApi) => void, reject!: (reason: Error) => void
    const promise = new Promise<CardSizingUiApi>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
beforeEach(() => {
    load.mockReset(); slot = document.createElement('div'); document.body.append(slot)
    current = { layout: 'standard', locale: 'en', active: true, task: {} }
    context = { host: slot, current: () => current, begin: () => true, reposition: vi.fn() }
    update = vi.fn(); dispose = vi.fn()
    mounted = { update, dismiss: vi.fn(() => true), dragging: () => false, dispose }
    mount = vi.fn((node: HTMLElement) => { node.replaceChildren(document.createElement('output')); return mounted })
    api = { mount }
})
afterEach(() => { document.body.replaceChildren() })

it('mounts once after loading without taking room before that, and disposes once', async () => {
    const waiting = deferred(); load.mockReturnValue(waiting.promise)
    const connection = connectCardSizing(context); connection.attach(slot); connection.update(); connection.attach(slot)
    expect(load).toHaveBeenCalledOnce(); expect(slot.childNodes).toHaveLength(0)
    waiting.resolve(api); await vi.waitFor(() => expect(mount).toHaveBeenCalledOnce())
    expect(slot.querySelector('button')).toBeNull(); connection.update(); expect(update).toHaveBeenCalledOnce()
    expect(connection.dismiss()).toBe(true); connection.attach(null); connection.attach(null); expect(dispose).toHaveBeenCalledOnce()
})

it('keeps failure explicit, updates locale/activity, and retries only a user click', async () => {
    const waiting = deferred(), again = deferred(); load.mockReturnValueOnce(waiting.promise).mockReturnValue(again.promise)
    const connection = connectCardSizing(context); connection.attach(slot); waiting.reject(new Error('Missing resource'))
    await vi.waitFor(() => expect(slot.textContent).toBe('Resize failed. Retry'))
    current = { ...current, locale: 'zh-CN', active: false }; connection.update()
    const button = slot.querySelector('button')!; expect(button.textContent).toBe('调整大小失败，重试'); expect(button.disabled).toBe(true)
    button.click(); expect(load).toHaveBeenCalledOnce()
    current = { ...current, active: true }; connection.update(); button.focus(); button.click(); button.click()
    expect(slot.firstChild).toBe(button); expect(button.textContent).toBe('加载大小调节…'); expect(button.disabled).toBe(true)
    again.resolve(api)
    await vi.waitFor(() => expect(mount).toHaveBeenCalledOnce()); expect(load).toHaveBeenCalledTimes(2)
})

it('rejects a late success for a disposed slot and never takes focus', async () => {
    const waiting = deferred(); load.mockReturnValue(waiting.promise)
    const connection = connectCardSizing(context); connection.attach(slot); connection.attach(null)
    const field = document.createElement('input'); document.body.append(field); field.focus(); waiting.resolve(api)
    await waiting.promise; await Promise.resolve()
    expect(mount).not.toHaveBeenCalled(); expect(document.activeElement).toBe(field); expect(slot.children).toHaveLength(0)
})

it('uses a new placeholder identity even when the same slot node is reattached', async () => {
    const first = deferred(), second = deferred(); load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const connection = connectCardSizing(context); connection.attach(slot); connection.attach(null); connection.attach(slot)
    first.resolve(api); await first.promise; await Promise.resolve(); expect(mount).not.toHaveBeenCalled()
    second.resolve(api); await vi.waitFor(() => expect(mount).toHaveBeenCalledOnce())
    connection.attach(null); expect(dispose).toHaveBeenCalledOnce()
})
