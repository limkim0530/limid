import type { HistoryRequest, NewHistoryEntry } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHistoryHandler } from '../../background/history-handler'
import { LocaleProvider } from '../../i18n/react'
import { createHistoryClient, type StorageChangeEvents } from '../../platform/chrome/runtime/history-client'
import { fakeStorageArea, memoryHistory, memorySettings, TEST_SETTINGS } from '../../test-utils/fakes'
import { inlineDictionary } from '../../test-utils/inline-speech'
import { HistoryPanel } from './HistoryPanel'

vi.mock('../markdown/markdown-lexer-api', () => ({ loadPageMarkdownLexer: () => Promise.resolve({ lex: () => [] }) }))
vi.mock('../markdown/MarkdownView', () => ({ createMarkdownView: () => ({ text }: { text: string }) => <div className="ai-markdown">{text}</div> }))

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
}
const entry = (text: string): NewHistoryEntry => ({ outputRenderingFormat: 'inherit' as const, text, result: `result for ${text}`, actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'Provider', modelId: 'm', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', surface: 'workbench' })
let root: Root
let element: HTMLDivElement
let mounted: boolean
let repository: ReturnType<typeof memoryHistory>
let client: ReturnType<typeof createHistoryClient>
let send: ReturnType<typeof vi.fn<(request: HistoryRequest) => Promise<unknown>>>
let barrier: ReturnType<typeof deferred<undefined>> | undefined
let failStar: boolean
let firstId: string
let thirdId: string
let listeners: Set<Parameters<StorageChangeEvents['addListener']>[0]>
const opened = vi.fn()

beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.useFakeTimers()
    barrier = undefined
    failStar = false
    opened.mockClear()
    repository = memoryHistory()
    firstId = (await repository.record(entry('first'), { maxItems: 1000 })).id
    await repository.record(entry('second'), { maxItems: 1000 })
    thirdId = (await repository.record(entry('third'), { maxItems: 1000 })).id
    await repository.setFavorite(firstId, true)
    await repository.setFavorite(thirdId, true)
    listeners = new Set()
    const session = fakeStorageArea()
    const set = session.set.bind(session)
    session.set = async (values) => {
        await set(values)
        for (const listener of listeners) listener(values, 'session')
    }
    const handler = createHistoryHandler({ extensionId: 'extension', repository, settings: memorySettings(TEST_SETTINGS), session })
    send = vi.fn(async (request: HistoryRequest) => {
        if (barrier && (request.type === 'history.favorite.set' || request.type === 'history.clear')) await barrier.promise
        if (request.type === 'history.favorite.set') {
            if (failStar) return { version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'history-failed', message: 'History update failed.', retryable: true } } }
        }
        return handler(request, { id: 'extension', url: 'chrome-extension://extension/sidepanel.html' })
    })
    client = createHistoryClient(send, { addListener: (listener) => { listeners.add(listener) }, removeListener: (listener) => { listeners.delete(listener) } })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    mounted = true
})
afterEach(async () => {
    if (mounted) await act(async () => { root.unmount() })
    element.remove()
    vi.useRealTimers()
})
const flush = async () => { await act(async () => { await Promise.resolve() }) }
async function render(locale: 'en' | 'zh-CN' = 'en', canOpen = true, now = 2000, markdown = true) {
    await act(async () => { root.render(<LocaleProvider locale={locale}><HistoryPanel client={client} enabled markdown={markdown} canOpen={canOpen} onOpen={opened} onOpenSettings={vi.fn()} now={() => now} /></LocaleProvider>) })
    await flush()
}
function button(text: string) {
    const found = [...element.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent?.trim() === text || node.getAttribute('aria-label') === text)
    if (!found) throw new Error(`Missing button ${text}`)
    return found
}
function filter() { return element.querySelector<HTMLInputElement>('.record-filter input')! }
async function click(text: string) { await act(async () => { if (text === 'Starred only') filter().click(); else button(text).click() }); await flush() }
function input() { return element.querySelector<HTMLInputElement>('input[type="search"]')! }
async function search(text: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
        input().dispatchEvent(new Event('input', { bubbles: true }))
        vi.advanceTimersByTime(200)
    })
    await flush()
}

describe('HistoryPanel stars and global clearing', () => {
    it('derives built-in badges from IDs while keeping custom recorded names through a pure locale update', async () => {
        await repository.record({ ...entry('story'), actionId: 'big-bang', actionName: 'Recorded story metadata' }, { maxItems: 1000 })
        await repository.record({ ...entry('custom'), actionId: 'constructor', actionName: 'Big Bang' }, { maxItems: 1000 })
        await render('en')
        const before = structuredClone(repository.items)
        await click('Show details for story')
        expect([...element.querySelectorAll('.badge')].map(item => item.textContent)).toContain('Big Bang')
        expect(element.textContent).not.toContain('Recorded story metadata')
        input().focus()
        const requestCount = send.mock.calls.length
        await render('zh-CN')
        expect(element.querySelector('.record-meta .badge')?.textContent).toBe('趣味短文')
        expect(document.activeElement).toBe(input())
        await click('展开“custom”的详情')
        expect(element.querySelector('.record-meta .badge')?.textContent).toBe('Big Bang')
        await click('展开“first”的详情')
        expect(element.querySelector('.record-meta .badge')?.textContent).toBe('翻译')
        expect(send).toHaveBeenCalledTimes(requestCount)
        expect(repository.items).toEqual(before)
        expect(opened).not.toHaveBeenCalled()
    })
    it('combines search and stars while retaining global totals and the workbench open gate', async () => {
        await render('en', false)
        expect(element.textContent).toContain('3 entries · 2 starred')
        expect(filter().checked).toBe(false)
        await click('Show details for first')
        expect(button('Open in workspace').disabled).toBe(true)
        expect(button('Unstar first').getAttribute('title')).toBe('Unstar first')
        await click('Starred only')
        expect([...element.querySelectorAll('[data-history-id]')].map((node) => node.getAttribute('data-history-id'))).toEqual([thirdId, firstId])
        await search('FIRST')
        expect(element.querySelectorAll('[data-history-id]')).toHaveLength(1)
        expect(element.textContent).toContain('3 entries · 2 starred')
        expect(input().maxLength).toBe(200)
    })
    it('clears the whole database, including invisible stars, under a zero-match query and restores search focus', async () => {
        await render()
        await search('no match')
        await click('Starred only')
        expect(element.textContent).toContain('No entries match your search.')
        expect(button('Clear all history').disabled).toBe(false)
        await click('Clear all history')
        expect(element.querySelector('[role="group"][aria-label*="including starred"]')).not.toBeNull()
        expect(document.activeElement).toBe(button('Delete all entries'))
        await click('Delete all entries')
        expect(await repository.count()).toBe(0)
        expect(element.textContent).toContain('0 entries · 0 starred')
        expect(document.activeElement).toBe(input())
    })
    it('cancels clear confirmation locally with Escape and cancels it when the filter changes', async () => {
        await render()
        await click('Clear all history')
        const bubbled = vi.fn()
        document.addEventListener('keydown', bubbled)
        await act(async () => { button('Delete all entries').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
        document.removeEventListener('keydown', bubbled)
        expect(bubbled).not.toHaveBeenCalled()
        expect(document.activeElement).toBe(button('Clear all history'))
        expect(await repository.count()).toBe(3)
        await click('Clear all history')
        await click('Starred only')
        expect(element.querySelector('.history-clear-confirm')).toBeNull()
    })
    it('leaves the Escape that ends a composition in the search field alone', async () => {
        await render()
        await click('Clear all history')
        const escape = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })
        await act(async () => { input().dispatchEvent(escape) })
        expect(escape.defaultPrevented).toBe(false)
        expect(element.querySelector('.history-clear-confirm')).not.toBeNull()
    })
    it('keeps submitted clear confirmation visible when Escape cannot cancel the pending write', async () => {
        await render()
        await click('Clear all history')
        barrier = deferred<undefined>()
        await click('Delete all entries')
        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        await act(async () => { element.querySelector('.history-clear-confirm')!.dispatchEvent(escape) })
        expect(escape.defaultPrevented).toBe(true)
        expect(element.querySelector('.history-clear-confirm')).not.toBeNull()
        expect(button('Keep').disabled).toBe(true)
        expect(send.mock.calls.filter(([request]) => request.type === 'history.clear')).toHaveLength(1)
        expect(await repository.count()).toBe(3)
        await act(async () => { barrier!.resolve(undefined) })
        await flush()
        expect(await repository.count()).toBe(0)
        expect(element.querySelector('.history-clear-confirm')).toBeNull()
        expect(document.activeElement).toBe(input())
    })
    it('moves focus to the preceding row and then Starred when the last visible star is removed', async () => {
        await render()
        await click('Starred only')
        await click('Unstar first')
        expect(document.activeElement).toBe(button('Unstar third'))
        await click('Unstar third')
        expect(document.activeElement).toBe(filter())
        expect(element.textContent).toContain('No starred entries yet.')
        expect(await repository.count()).toBe(3)
        expect(button('Clear all history').disabled).toBe(false)
    })
    it('shows confirmed aria-pressed only, disables duplicate writes, and allows the latest filter during a pending write', async () => {
        await render()
        barrier = deferred<undefined>()
        await act(async () => { button('Star second').click(); button('Star second').click() })
        expect(send.mock.calls.filter(([request]) => request.type === 'history.favorite.set')).toHaveLength(1)
        expect(button('Star second').getAttribute('aria-pressed')).toBe('false')
        expect(button('Star second').disabled).toBe(true)
        expect(button('Clear all history').disabled).toBe(true)
        await click('Starred only')
        expect(filter().disabled).toBe(false)
        await act(async () => { barrier!.resolve(undefined) })
        await flush()
        expect(button('Unstar second').getAttribute('aria-pressed')).toBe('true')
        expect(element.querySelectorAll('[data-history-id]')).toHaveLength(3)
    })
    it('keeps a failed star false and restores its focus after reading current truth', async () => {
        await render()
        failStar = true
        await click('Star second')
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('History could not be updated.')
        expect(button('Star second').getAttribute('aria-pressed')).toBe('false')
        expect(document.activeElement).toBe(button('Star second'))
        failStar = false
        await click('Star second')
        expect(button('Unstar second').getAttribute('aria-pressed')).toBe('true')
        expect(element.querySelector('[role="alert"]')).toBeNull()
    })
    it('renders Chinese labels and distinct unstarred empty state', async () => {
        await render('zh-CN')
        expect(element.textContent).toContain('共 3 条 · 星标 2 条')
        expect(button('给“second”加星标').getAttribute('aria-pressed')).toBe('false')
        await act(async () => element.querySelector<HTMLInputElement>('.record-filter input')!.click()); await flush()
        await click('取消“first”的星标')
        await click('取消“third”的星标')
        expect(element.textContent).toContain('暂无星标')
        expect(document.activeElement).toBe(element.querySelector('.record-filter input'))
    })
    it('keeps an empty truncated page actionable without claiming no matches', async () => {
        repository.items = Array.from({ length: 2001 }, (_, index) => ({ ...entry(`ordinary ${index}`), schemaVersion: 1, id: `h${index}`, dedupeKey: index.toString(16).padStart(64, '0'), createdAt: index, updatedAt: index, favorite: false }))
        await render()
        await search('absent')
        expect(element.textContent).toContain('The search stopped after checking')
        expect(element.textContent).not.toContain('No entries match your search.')
        expect(button('Load more').disabled).toBe(false)
        await click('Load more')
        expect(element.textContent).toContain('No entries match your search.')
    })
    it('allows the submitted worker write to finish after unmount while unsubscribing the UI', async () => {
        await render()
        barrier = deferred<undefined>()
        await click('Star second')
        await act(async () => { root.unmount() })
        mounted = false
        expect(listeners.size).toBe(0)
        await act(async () => { barrier!.resolve(undefined) })
        await flush()
        expect(repository.items.find((row) => row.text === 'second')?.favorite).toBe(true)
    })

    it('uses local midnight and keeps a single group and cursor order across pages of equal timestamps', async () => {
        const now = new Date(2026, 2, 9, 0, 15).getTime()
        const today = new Date(2026, 2, 9).getTime()
        const yesterday = new Date(2026, 2, 8, 1).getTime()
        const older = new Date(2026, 2, 7, 23, 45).getTime()
        repository.items = Array.from({ length: 34 }, (_, index) => {
            const updatedAt = index === 0 ? today : index === 33 ? older : yesterday
            const id = String(100 - index)
            return { ...entry(id), schemaVersion: 1, id, dedupeKey: id.padStart(64, '0'), createdAt: updatedAt, updatedAt, favorite: false }
        })
        await render('en', true, now)
        const titles = () => [...element.querySelectorAll('.history-day h2')].map(node => node.textContent)
        expect(titles()).toEqual(['Today', 'Yesterday'])
        expect(element.querySelectorAll('[data-history-id]')).toHaveLength(30)
        await click('Load more')
        expect(titles()).toEqual(['Today', 'Yesterday', 'Mar 7, 2026'])
        expect([...element.querySelectorAll('[data-history-id]')].map(node => node.getAttribute('data-history-id'))).toEqual(repository.items.map(item => item.id))
    })

    it('shows a dictionary entry as Vocabulary does and keeps every other result as plain text', async () => {
        const raw = inlineDictionary(), formatted = '**Plain** result\n\n1. first\n\n2. second'
        await repository.record({ ...entry('run'), result: raw }, { maxItems: 1000 })
        await repository.record({ ...entry('raw run'), result: raw, outputRenderingFormat: 'text' }, { maxItems: 1000 })
        await repository.record({ ...entry('sentence'), result: formatted }, { maxItems: 1000 })
        await render('zh-CN')
        const full = async (text: string) => {
            await click(`展开“${text}”的详情`)
            await act(async () => { await vi.dynamicImportSettled() })
            return element.querySelector('.history-result-full')!
        }
        const shown = raw.replace('Word: run', '词条：run')
        expect((await full('run')).querySelector('.ai-markdown')?.textContent).toBe(shown)
        expect((await full('raw run')).querySelector('.plain')?.textContent).toBe(shown)
        const other = await full('sentence')
        expect(other.textContent).toBe(formatted); expect(other.querySelector('.ai-markdown')).toBeNull()
        await render('zh-CN', true, 2000, false)
        expect((await full('run')).querySelector('.plain')?.textContent).toBe(shown)
    })
    it('copies the entire saved result and discards feedback after a disclosure is replaced', async () => {
        const value = 'a'.repeat(239) + '😀' + '\n' + '翻译'.repeat(200)
        await repository.record({ ...entry('long'), result: value }, { maxItems: 1000 })
        const written = deferred<undefined>()
        const writeText = vi.fn().mockReturnValueOnce(written.promise).mockResolvedValue(undefined)
        const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
        try {
            await render()
            const row = Array.from(element.querySelectorAll('.history-item')).find(item => item.textContent?.startsWith('long'))!
            expect(row.querySelector('.history-result')?.textContent).toBe('a'.repeat(239) + '…')
            expect(row.querySelector('.history-result-full')).toBeNull()
            await click('Show details for long')
            expect(row.querySelector('.history-result-full')?.textContent).toBe(value)
            await click('Copy result')
            expect(writeText).toHaveBeenCalledExactlyOnceWith(value)
            await click('Show details for first')
            await act(async () => { written.resolve(undefined) })
            expect(element.textContent).not.toContain('Copied')
            await click('Copy result')
            expect(writeText).toHaveBeenLastCalledWith('result for first')
            expect(element.textContent).toContain('Copied')
        } finally {
            if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
            else Reflect.deleteProperty(navigator, 'clipboard')
        }
    })
})
