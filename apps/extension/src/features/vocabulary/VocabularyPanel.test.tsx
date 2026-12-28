import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { lexMarkdown } from '../markdown/lex-markdown'
import { controlledVocabularyClient, vocabularyItem as item } from '../../test-utils/vocabulary'
import { VocabularyPanel } from './VocabularyPanel'

let root: Root
let element: HTMLDivElement
let control: ReturnType<typeof controlledVocabularyClient>
const opened = vi.fn()
const listened = vi.fn()
async function render(client: VocabularyClient = control.client, locale: 'en' | 'zh-CN' = 'en') {
    await act(async () => { root.render(<LocaleProvider locale={locale}><VocabularyPanel client={client} canOpen onOpen={opened} onListen={listened} onOpenSettings={vi.fn()} onOpenVocabularySettings={vi.fn()} /></LocaleProvider>) })
}
async function settle(index: number, ids: string[], count = ids.length, source = control) {
    await act(async () => { source.pages[index]!.pending.resolve({ items: ids.map(item), truncated: false }); source.counts[index]!.resolve(count) })
}
function button(text: string) {
    const node = [...element.querySelectorAll<HTMLButtonElement>('button')].find(value => (value.getAttribute('aria-label') ?? value.textContent?.trim()) === text)
    if (!node) throw new Error('Missing button ' + text)
    return node
}
const searchInput = () => element.querySelector<HTMLInputElement>('input[type="search"]')!
const deleteButton = (id: string) => element.querySelector<HTMLButtonElement>('[data-vocabulary-id="' + id + '"] button.danger')!
const disclosure = (id: string) => element.querySelector<HTMLButtonElement>('[data-vocabulary-id="' + id + '"] .record-disclosure')!
async function click(node: HTMLElement) { await act(async () => { node.focus(); node.click() }) }
async function remove(id: string) {
    if (disclosure(id).getAttribute('aria-expanded') !== 'true') await click(disclosure(id))
    await click(deleteButton(id))
}
async function search(query: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput(), query)
        searchInput().dispatchEvent(new Event('input', { bubbles: true }))
        vi.advanceTimersByTime(200)
    })
}
beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.useFakeTimers()
    control = controlledVocabularyClient()
    opened.mockClear()
    listened.mockClear()
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('VocabularyPanel confirmation and focus', () => {
    it('keeps the empty-state Vocabulary destination separate from generation configuration', async () => {
        const vocabularySettings = vi.fn(), configuration = vi.fn()
        await act(async () => root.render(<LocaleProvider locale="en"><VocabularyPanel client={control.client} canOpen onOpen={opened}
            onOpenSettings={configuration} onOpenVocabularySettings={vocabularySettings} generation={{
                actions: [], providerName: undefined, modelId: undefined, disabled: true, getDefaults: () => ({ sourceLanguage: 'en', targetLanguage: 'zh-Hans' }),
                onGenerate: () => false, onInvalidate: () => undefined, onOpenWorkspace: () => undefined,
            }} /></LocaleProvider>))
        await settle(0, [])
        await click(button('Vocabulary settings'))
        expect(vocabularySettings).toHaveBeenCalledOnce()
        expect(configuration).not.toHaveBeenCalled()
        const scope = vocabularySettings.mock.calls[0]![1] as { signal: AbortSignal; current(): boolean }
        expect(scope.current()).toBe(true)
        await click(button('Write with vocabulary'))
        expect(scope.signal.aborted).toBe(true)
        expect(scope.current()).toBe(false)
        await click(button('Open settings'))
        expect(configuration).toHaveBeenCalledOnce()
        expect(vocabularySettings).toHaveBeenCalledOnce()
    })
    it('distinguishes loading from empty and keeps review/clear unavailable before count is known', async () => {
        await render()
        expect(element.querySelector('section')?.getAttribute('aria-busy')).toBe('true')
        expect(element.textContent).not.toContain('Words you save from a result will appear here.')
        expect(button('Start review').disabled).toBe(true)
        expect(button('Clear all').disabled).toBe(true)
        expect(searchInput().maxLength).toBe(200)
        await settle(0, [], 0)
        expect(element.textContent).toContain('Words you save from a result will appear here.')
        expect(element.querySelector('section')?.getAttribute('aria-busy')).toBe('false')
    })
    it('clears all saved words under a zero-match search, with Keep/Escape and final search focus', async () => {
        await render()
        await settle(0, ['a', 'b', 'c'])
        await search('absent')
        await settle(1, [], 3)
        expect(button('Clear all').disabled).toBe(false)
        expect(element.textContent).toContain('No words match your search.')
        await click(button('Clear all'))
        expect(document.activeElement).toBe(button('Delete all words'))
        expect(element.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Delete all saved words? This cannot be undone.')
        await click(button('Keep'))
        expect(document.activeElement).toBe(button('Clear all'))
        await click(button('Clear all'))
        const composing = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })
        await act(async () => { searchInput().dispatchEvent(composing) })
        expect(composing.defaultPrevented).toBe(false)
        expect(button('Delete all words')).toBeTruthy()
        const bubbled = vi.fn()
        document.addEventListener('keydown', bubbled)
        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        await act(async () => { button('Delete all words').dispatchEvent(escape) })
        document.removeEventListener('keydown', bubbled)
        expect(escape.defaultPrevented).toBe(true)
        expect(bubbled).not.toHaveBeenCalled()
        expect(control.clears).toHaveLength(0)
        expect(document.activeElement).toBe(button('Clear all'))
        await click(button('Clear all'))
        await click(button('Delete all words'))
        await act(async () => { control.clears[0]!.resolve(undefined) })
        await settle(2, [], 0)
        expect(element.querySelector('[role="group"]')).toBeNull()
        expect(document.activeElement).toBe(searchInput())
    })
    it('keeps busy confirmation on Escape, rejects duplicate writes, accepts latest search and does not steal moved focus', async () => {
        await render()
        await settle(0, ['a', 'b'])
        await click(disclosure('a'))
        await click(button('Clear all'))
        await act(async () => { button('Delete all words').click(); button('Delete all words').click() })
        expect(control.clears).toHaveLength(1)
        expect(button('Keep').disabled).toBe(true)
        for (const name of ['Start review', 'Open in workspace', 'Listen to a', 'Delete']) expect(button(name).disabled).toBe(true)
        expect(searchInput().disabled).toBe(false)
        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        await act(async () => { element.querySelector('[role="group"]')!.dispatchEvent(escape) })
        expect(escape.defaultPrevented).toBe(true)
        expect(element.querySelector('[role="group"]')).not.toBeNull()
        await act(async () => { searchInput().focus() })
        await search('latest')
        expect(control.pages).toHaveLength(1)
        expect(element.querySelector('[role="group"]')).not.toBeNull()
        await act(async () => { control.clears[0]!.resolve(undefined) })
        expect(control.pages[1]!.query).toEqual({ limit: 30, query: 'latest' })
        expect(button('Keep').disabled).toBe(true)
        await settle(1, [], 0)
        expect(document.activeElement).toBe(searchInput())
        expect(element.querySelector('[role="group"]')).toBeNull()
    })
    it('names the language only on rows that share a spelling', async () => {
        await render()
        await act(async () => {
            control.pages[0]!.pending.resolve({ items: [{ ...item('en'), term: 'Gift' }, { ...item('de'), term: 'gift', sourceLanguage: 'de' }, item('other')], truncated: false })
            control.counts[0]!.resolve(3)
        })
        expect([...element.querySelectorAll('.vocabulary-term')].map(node => node.textContent)).toEqual(['Gift · English', 'gift · German', 'other'])
        expect(disclosure('de').getAttribute('aria-label')).toBe('Show details for gift · German')
        await click(button('Listen to gift · German'))
        expect(listened).toHaveBeenCalledWith(expect.objectContaining({ id: 'de', term: 'gift' }))
        await render(undefined, 'zh-CN')
        expect(element.querySelector('[data-vocabulary-id="de"] .vocabulary-term')?.textContent).toBe('gift · 德语')
    })

    it('restores deletion focus to the original next row, then previous row, then search', async () => {
        await render()
        await settle(0, ['a', 'b', 'c'])
        await remove('b')
        await act(async () => { control.forgets[0]!.pending.resolve(undefined) })
        await settle(1, ['a', 'c'])
        expect(document.activeElement).toBe(disclosure('c'))
        await remove('c')
        await act(async () => { control.forgets[1]!.pending.resolve(undefined) })
        await settle(2, ['a'])
        expect(document.activeElement).toBe(disclosure('a'))
        await remove('a')
        await act(async () => { control.forgets[2]!.pending.resolve(undefined) })
        await settle(3, [])
        expect(document.activeElement).toBe(searchInput())
    })
    it('leaves user focus on search when they move away during deletion', async () => {
        await render()
        await settle(0, ['a', 'b'])
        await remove('a')
        await act(async () => { searchInput().focus(); control.forgets[0]!.pending.resolve(undefined) })
        await settle(1, ['b'])
        expect(document.activeElement).toBe(searchInput())
    })
    it('preserves rows/count on failed modification, localizes safe fallbacks and keeps read errors separate', async () => {
        await render()
        await settle(0, ['a', 'b'])
        await remove('a')
        await act(async () => { control.forgets[0]!.pending.reject(new Error('private cause')) })
        expect(element.querySelectorAll('[data-vocabulary-id]')).toHaveLength(2)
        await settle(1, ['a', 'b'])
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('Could not delete this word.')
        expect(element.textContent).not.toContain('private cause')
        expect(document.activeElement).toBe(deleteButton('a'))
        await remove('a')
        await act(async () => { control.forgets[1]!.pending.reject(new Error('another private cause')) })
        await act(async () => { control.pages[2]!.pending.reject(new Error('private read')); control.counts[2]!.resolve(2) })
        expect(element.querySelectorAll('[role="alert"]')).toHaveLength(2)
        expect(element.textContent).toContain('Could not load the vocabulary.')
        expect(document.activeElement).toBe(button('Retry'))
        expect(deleteButton('a').disabled).toBe(true)
    })
    it('closes a successful clear even when refresh fails and restores focus to the read Retry', async () => {
        await render()
        await settle(0, ['a'])
        await click(button('Clear all'))
        await click(button('Delete all words'))
        await act(async () => { control.clears[0]!.resolve(undefined) })
        await act(async () => { control.pages[1]!.pending.reject(new Error('read')); control.counts[1]!.resolve(0) })
        expect(element.querySelector('[role="group"]')).toBeNull()
        expect(element.textContent).toContain('Could not load the vocabulary.')
        expect(element.textContent).not.toContain('Could not clear the vocabulary.')
        expect(document.activeElement).toBe(button('Retry'))
        await click(button('Retry'))
        await settle(2, [])
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(control.clears).toHaveLength(1)
    })
    it.each(['success', 'failure'])('old clear %s cannot close the new client confirmation or move its focus', async (outcome) => {
        await render()
        await settle(0, ['old'])
        await click(button('Clear all'))
        await click(button('Delete all words'))
        const next = controlledVocabularyClient()
        await render(next.client)
        await settle(0, ['new'], 1, next)
        await click(button('Clear all'))
        const focused = document.activeElement
        await act(async () => { if (outcome === 'success') control.clears[0]!.resolve(undefined); else control.clears[0]!.reject(new Error('stale failure')) })
        expect(element.querySelector('[role="group"]')).not.toBeNull()
        expect(document.activeElement).toBe(focused)
        expect(element.textContent).not.toContain('Could not clear')
        expect(next.pages).toHaveLength(1)
        expect(element.querySelector('[data-vocabulary-id="new"]')).not.toBeNull()
    })
    it('keeps a running review round across list notifications without sampling or reviewing again', async () => {
        const sample = vi.fn(async () => [item('a')])
        const review = vi.spyOn(control.client, 'review')
        control.client.sample = sample
        await render()
        await settle(0, ['a'])
        await click(button('Start review'))
        expect(sample).toHaveBeenCalledOnce()
        await act(async () => { for (const listener of control.listeners) listener() })
        await settle(1, [])
        expect(element.querySelector('.vocabulary-panel')).toBeNull()
        expect(element.textContent).toContain('a')
        expect(sample).toHaveBeenCalledOnce()
        expect(review).not.toHaveBeenCalled()
    })
    it('uses the Chinese irreversible confirmation and delete failure text', async () => {
        await render(control.client, 'zh-CN')
        await settle(0, ['a'])
        await click(button('全部清除'))
        expect(element.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('删除全部生词？此操作无法撤销。')
        await click(button('删除全部单词'))
        await act(async () => { control.clears[0]!.reject(new Error('private')) })
        await settle(1, ['a'])
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('无法清空生词本。')
    })
})
