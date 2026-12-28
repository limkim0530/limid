import type { HistoryStats } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import type { HistoryClient } from '../../platform/chrome/runtime/history-client'
import { HistorySettingsSection } from './HistorySettingsSection'

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
function controlledClient() {
    const stats: ReturnType<typeof deferred<HistoryStats>>[] = []
    const cleared = deferred<undefined>()
    const clear = vi.fn(() => cleared.promise)
    const listeners = new Set<() => void>()
    const client: HistoryClient = {
        stats: vi.fn(() => { const pending = deferred<HistoryStats>(); stats.push(pending); return pending.promise }),
        count: vi.fn(), list: vi.fn(), setFavorite: vi.fn(), remove: vi.fn(), clear,
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    return { client, stats, cleared, clear, listeners }
}
let root: Root
let element: HTMLDivElement
let control: ReturnType<typeof controlledClient>
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    control = controlledClient()
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove() })
async function render(client = control.client, locale: 'en' | 'zh-CN' = 'en') {
    await act(async () => { root.render(<LocaleProvider locale={locale}><HistorySettingsSection client={client} value={{ enabled: true, maxItems: 100 }} onChange={vi.fn()} /></LocaleProvider>) })
}
function button(text: string) {
    const found = [...element.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent === text)
    if (!found) throw new Error(`Missing button ${text}`)
    return found
}

describe('history retention settings', () => {
    it.each(['success', 'failure'])('ignores stale count %s after a newer notification refresh', async (outcome) => {
        await render()
        await act(async () => { for (const listener of control.listeners) listener() })
        await act(async () => { control.stats[1]!.resolve({ count: 3, favoriteCount: 2 }) })
        await act(async () => { if (outcome === 'success') control.stats[0]!.resolve({ count: 99, favoriteCount: 99 }); else control.stats[0]!.reject(new Error('old count')) })
        expect(element.textContent).toContain('3 entries stored · 2 starred')
        expect(element.textContent).not.toContain('Entry count unavailable')
        expect(element.querySelector('input[type="number"]')?.getAttribute('aria-label')).toBe('Automatic retention target')
        expect(element.textContent).toContain('only removes older unstarred entries')
    })
    it('invalidates a pre-write count and refreshes after committed clear without a notification', async () => {
        await render()
        await act(async () => { control.stats[0]!.resolve({ count: 3, favoriteCount: 2 }) })
        await act(async () => { button('Clear history').click() })
        expect(element.textContent).toContain('Delete all history, including starred entries?')
        await act(async () => {
            // The last rendered handler is still usable while this refresh begins, before the disabled render.
            for (const listener of control.listeners) listener()
            button('Delete all entries').click()
            button('Delete all entries').click()
        })
        expect(control.clear).toHaveBeenCalledOnce()
        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        await act(async () => { element.querySelector('.history-settings-confirm')!.dispatchEvent(escape) })
        expect(escape.defaultPrevented).toBe(true)
        expect(element.querySelector('.history-settings-confirm')).not.toBeNull()
        expect(button('Keep').disabled).toBe(true)
        await act(async () => { control.stats[1]!.resolve({ count: 99, favoriteCount: 99 }) })
        expect(element.textContent).not.toContain('99 entries')
        await act(async () => { control.cleared.resolve(undefined) })
        await act(async () => { control.stats[2]!.resolve({ count: 0, favoriteCount: 0 }) })
        expect(element.textContent).toContain('0 entries stored · 0 starred')
        expect(element.textContent).toContain('History cleared.')
        expect(button('Clear history').disabled).toBe(true)
    })
    it('keeps failed clears separate from current count and offers retry for unreadable statistics', async () => {
        await render()
        await act(async () => { control.stats[0]!.reject(new Error('cannot count')) })
        expect(element.textContent).toContain('Entry count unavailable.')
        await act(async () => { button('Retry').click() })
        await act(async () => { control.stats[1]!.resolve({ count: 1, favoriteCount: 1 }) })
        await act(async () => { button('Clear history').click() })
        await act(async () => { button('Delete all entries').click() })
        await act(async () => { control.cleared.reject(new Error('clear failed')) })
        await act(async () => { control.stats[2]!.resolve({ count: 1, favoriteCount: 1 }) })
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('Could not clear history.')
        expect(element.textContent).toContain('1 entry stored · 1 starred')
        expect(button('Delete all entries').disabled).toBe(false)
    })
    it('cancels old client statistics and renders the Chinese retention explanation', async () => {
        await render()
        const next = controlledClient()
        await render(next.client, 'zh-CN')
        await act(async () => { next.stats[0]!.resolve({ count: 10, favoriteCount: 8 }); control.stats[0]!.resolve({ count: 200, favoriteCount: 200 }) })
        expect(control.listeners.size).toBe(0)
        expect(element.textContent).toContain('已保存 10 条记录 · 星标 8 条')
        expect(element.textContent).toContain('自动保留目标')
        expect(element.textContent).toContain('下一次保存或导入时执行')
    })
})
