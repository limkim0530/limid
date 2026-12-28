import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary, PageErrorFallback } from './ErrorBoundary'

let root: Root
let element: HTMLDivElement
let explode = false

function Bomb() {
    if (explode) throw new Error('render failed')
    return <p>content</p>
}

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})

afterEach(async () => {
    vi.restoreAllMocks()
    await act(async () => { root.unmount() })
    element.remove()
})

describe('ErrorBoundary', () => {
    it('renders the fallback when a child throws and the children again after reset', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        explode = true
        await act(async () => {
            root.render(<ErrorBoundary fallback={(reset) => <button type="button" onClick={reset}>fallback</button>}><Bomb /></ErrorBoundary>)
        })
        expect(element.textContent).toBe('fallback')
        explode = false
        await act(async () => { element.querySelector('button')!.click() })
        expect(element.textContent).toBe('content')
    })

    it('tells its owner when a child has thrown', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const onError = vi.fn()
        explode = false
        await act(async () => { root.render(<ErrorBoundary fallback={() => <p>fallback</p>} onError={onError}><Bomb /></ErrorBoundary>) })
        expect(onError).not.toHaveBeenCalled()
        explode = true
        await act(async () => { root.render(<ErrorBoundary fallback={() => <p>fallback</p>} onError={onError}><Bomb key="again" /></ErrorBoundary>) })
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'render failed' }))
    })

    it('leaves healthy children alone', async () => {
        explode = false
        await act(async () => { root.render(<ErrorBoundary fallback={() => <p>fallback</p>}><Bomb /></ErrorBoundary>) })
        expect(element.textContent).toBe('content')
    })

    it('page fallback is an alert with a reload button', async () => {
        const reload = vi.fn()
        await act(async () => { root.render(<PageErrorFallback reload={reload} />) })
        expect(element.querySelector('[role="alert"]')?.textContent).toMatch(/Something went wrong on this page\.|页面出错了。/)
        await act(async () => { element.querySelector('button')!.click() })
        expect(reload).toHaveBeenCalledOnce()
    })
})
