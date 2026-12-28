import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConsentClient } from '../../platform/chrome/runtime/consent-client'
import { ConsentGate } from './ConsentGate'
import { ConsentSection } from './ConsentSection'

let root: Root, element: HTMLDivElement, accepted: boolean, listeners: Set<() => void>
let client: { load: ReturnType<typeof vi.fn<ConsentClient['load']>>; set: ReturnType<typeof vi.fn<ConsentClient['set']>>; subscribe: ConsentClient['subscribe'] }

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    accepted = false
    listeners = new Set()
    client = {
        load: vi.fn<ConsentClient['load']>(async () => accepted),
        set: vi.fn<ConsentClient['set']>(async (next) => { accepted = next; for (const listener of listeners) listener(); return accepted }),
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove() })

const button = (name: string): HTMLButtonElement => {
    const found = [...element.querySelectorAll('button')].find((item) => item.textContent === name)
    if (!found) throw new Error(`No button ${name}`)
    return found
}
const click = async (name: string): Promise<void> => { await act(async () => { button(name).click() }) }

describe('ConsentGate', () => {
    const render = async (language?: 'zh-CN'): Promise<void> => {
        const savedAppearance = { read: () => language && { theme: 'system' as const, language, fontSize: 'default' as const, density: 'comfortable' as const, accentColor: null } }
        await act(async () => { root.render(<StrictMode><ConsentGate client={client} savedAppearance={savedAppearance} uiLanguage="en-US"><p>The page</p></ConsentGate></StrictMode>) })
    }

    it('shows nothing before the answer, then the page only after a click on Agree', async () => {
        let answer!: (value: boolean) => void
        client.load.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
        await render()
        expect(element.textContent).toBe('')
        await act(async () => { answer(false) })
        expect(element.textContent).not.toContain('The page')
        expect(document.activeElement?.textContent).toBe('Before you start')
        expect(element.textContent).toContain('Reload the web pages that are already open')
        expect(client.set).not.toHaveBeenCalled()
        await click('Agree and start')
        expect(client.set).toHaveBeenCalledExactlyOnceWith(true)
        expect(element.textContent).toBe('The page')
    })

    it('follows an agreement and a withdrawal made on another page', async () => {
        accepted = true
        await render()
        expect(element.textContent).toBe('The page')
        await act(async () => { accepted = false; for (const listener of listeners) listener() })
        expect(element.textContent).not.toContain('The page')
        await act(async () => { accepted = true; for (const listener of listeners) listener() })
        expect(element.textContent).toBe('The page')
    })

    it('asks when the answer cannot be read, but keeps a page that is already shown', async () => {
        client.load.mockRejectedValue(new Error('no answer'))
        await render()
        expect(button('Agree and start').disabled).toBe(false)
        await click('Agree and start')
        expect(element.textContent).toBe('The page')
        await act(async () => { for (const listener of listeners) listener() })
        expect(element.textContent).toBe('The page')
    })

    it('stays and says so when the agreement cannot be saved', async () => {
        await render()
        client.set.mockRejectedValueOnce(new Error('disk'))
        await click('Agree and start')
        expect(element.querySelector('[role="alert"]')?.textContent).toBe('Could not save your choice. Please try again.')
        await click('Agree and start')
        expect(element.textContent).toBe('The page')
    })

    it('uses the saved interface language', async () => {
        await render('zh-CN')
        expect(document.documentElement.lang).toBe('zh-CN')
        expect(button('同意并开始使用').disabled).toBe(false)
    })
})

describe('ConsentSection', () => {
    const render = async (unsaved = false): Promise<void> => { await act(async () => { root.render(<ConsentSection client={client} unsaved={unsaved} />) }) }

    it('withdraws after a second click, and can be left before that', async () => {
        await render()
        await click('Withdraw')
        await click('Keep')
        await click('Withdraw')
        await act(async () => { button('Withdraw now').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
        expect(client.set).not.toHaveBeenCalled()
        await click('Withdraw')
        await click('Withdraw now')
        expect(client.set).toHaveBeenCalledExactlyOnceWith(false)
    })

    it('warns about unsaved changes before the second click only', async () => {
        await render(true)
        expect(element.querySelector('[role="status"]')).toBeNull()
        await click('Withdraw')
        expect(element.querySelector('[role="status"]')?.textContent).toBe('Your unsaved changes will be lost.')
    })

    it('says so when it fails, and can be tried again', async () => {
        client.set.mockRejectedValueOnce(new Error('disk'))
        await render()
        await click('Withdraw')
        await click('Withdraw now')
        expect(element.querySelector('[role="alert"]')?.textContent).toBe('Could not withdraw. Please try again.')
        await click('Withdraw now')
        expect(client.set).toHaveBeenCalledTimes(2)
    })
})
