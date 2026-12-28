// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { REGION_OVERLAY_PORT } from '../region-overlay'
import { acceptEscape, forwardEscape } from './region-overlay-link'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const event = () => {
    const listeners: ((value: never) => void)[] = []
    return { addListener: (listener: (value: never) => void) => { listeners.push(listener) }, emit: (value?: unknown) => { for (const listener of listeners) listener(value as never) } }
}
const createPort = (overrides: object = {}) => ({
    name: REGION_OVERLAY_PORT, sender: { url: 'chrome-extension://id/region-capture.html#a', tab: { windowId: 7 } },
    onMessage: event(), onDisconnect: event(), postMessage: vi.fn(), disconnect: vi.fn(), ...overrides,
})
const press = (init: KeyboardEventInit) => {
    const pressed = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }), own = vi.fn()
    document.body.addEventListener('keydown', own, { once: true })
    document.body.dispatchEvent(pressed)
    document.body.removeEventListener('keydown', own)
    return { prevented: pressed.defaultPrevented, own: own.mock.calls.length }
}

it('the side panel passes Esc to the overlay of its window only while that overlay is connected', () => {
    const onConnect = event()
    vi.stubGlobal('chrome', { runtime: { onConnect, getURL: (path: string) => `chrome-extension://id${path}` } })
    forwardEscape(7)
    const others = [createPort({ name: 'other' }), createPort({ sender: { url: 'https://example.com/', tab: { windowId: 7 } } }), createPort({ sender: { url: 'chrome-extension://id/region-capture.html#b', tab: { windowId: 8 } } })]
    for (const other of others) onConnect.emit(other)
    expect(press({ key: 'Escape' })).toEqual({ prevented: false, own: 1 })

    const overlay = createPort()
    onConnect.emit(overlay)
    expect(press({ key: 'Enter' })).toEqual({ prevented: false, own: 1 })
    expect(press({ key: 'Escape', isComposing: true })).toEqual({ prevented: false, own: 1 })
    expect(overlay.postMessage).not.toHaveBeenCalled()
    expect(press({ key: 'Escape' })).toEqual({ prevented: true, own: 0 })
    expect(overlay.postMessage).toHaveBeenCalledTimes(1)
    for (const other of others) expect(other.postMessage).not.toHaveBeenCalled()

    overlay.onDisconnect.emit()
    expect(press({ key: 'Escape' })).toEqual({ prevented: false, own: 1 })
})

it('the overlay closes on a message and is unreachable while its tab is hidden', () => {
    const ports: ReturnType<typeof createPort>[] = [], close = vi.fn(), hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal('chrome', { runtime: { connect: vi.fn(() => { ports.push(createPort()); return ports.at(-1) }) } })
    const show = (visible: boolean) => { hidden.mockReturnValue(!visible); document.dispatchEvent(new Event('visibilitychange')) }
    acceptEscape(close)
    ports[0]!.onMessage.emit('close')
    expect(close).toHaveBeenCalledTimes(1)
    show(false)
    expect(ports[0]!.disconnect).toHaveBeenCalledTimes(1)
    show(true)
    expect(ports).toHaveLength(2)
    ports[1]!.onMessage.emit('close')
    expect(close).toHaveBeenCalledTimes(2)
})
