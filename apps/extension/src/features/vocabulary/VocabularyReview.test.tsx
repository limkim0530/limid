import type { VocabularyItemV1 } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { VocabularyReview, type VocabularyReviewProps } from './VocabularyReview'

vi.mock('../markdown/markdown-lexer-api', () => ({ loadPageMarkdownLexer: () => Promise.resolve({ lex: () => [] }) }))
vi.mock('../markdown/MarkdownView', () => ({ createMarkdownView: () => ({ text }: { text: string }) => <div className="ai-markdown">{text}</div> }))

const word = (id: string, extra: Partial<VocabularyItemV1> = {}): VocabularyItemV1 => ({
    schemaVersion: 1, id, dedupeKey: 'b'.repeat(64), term: id, description: `Secret explanation for ${id}`,
    sourceLanguage: 'en', targetLanguage: 'zh-Hans', createdAt: 1, updatedAt: 2, reviewCount: 0, ...extra,
})

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
}

let root: Root
let element: HTMLDivElement

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

async function render(client: VocabularyReviewProps['client'], props: Partial<Omit<VocabularyReviewProps, 'client'>> = {}, locale: 'en' | 'zh-CN' = 'en'): Promise<void> {
    await act(async () => { root.render(<LocaleProvider locale={locale}><VocabularyReview client={client} onExit={() => undefined} {...props} /></LocaleProvider>) })
}

function button(label: string): HTMLButtonElement {
    const found = [...element.querySelectorAll('button')].find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent) === label)
    if (!found) throw new Error(`Button missing: ${label}`)
    return found
}

async function click(label: string): Promise<void> {
    await act(async () => { button(label).click() })
}

describe('local vocabulary review', () => {
    it('keeps answers out of the DOM, counts revealed words, skips without writing and starts a new round', async () => {
        const items = [word('alpha'), word('beta')]
        const sample = vi.fn(() => Promise.resolve(items))
        const review = vi.fn((id: string) => Promise.resolve(word(id, { reviewCount: 1, description: `Updated explanation for ${id}` })))
        await render({ sample, review })
        expect(element.querySelector('#review-term')?.textContent).toBe('alpha')
        expect(document.activeElement?.id).toBe('review-term')
        expect(element.textContent).not.toContain('Secret explanation')
        expect(element.querySelector('#review-answer')?.hasAttribute('hidden')).toBe(true)
        expect(element.querySelector('#review-answer')?.textContent).toBe('')
        expect(review).not.toHaveBeenCalled()
        await click('Skip')
        expect(element.querySelector('#review-term')?.textContent).toBe('beta')
        expect(review).not.toHaveBeenCalled()
        await click('Reveal answer')
        expect(review).toHaveBeenCalledExactlyOnceWith('beta')
        expect(element.querySelector('#review-answer')?.textContent).toContain('Updated explanation for beta')
        expect(element.textContent).toContain('Reviewed 1 time')
        await click('Finish round')
        expect(element.textContent).toContain('1 reviewed · 1 skipped')
        await click('Review another round')
        expect(sample).toHaveBeenCalledTimes(2)
        expect(element.querySelector('#review-term')?.textContent).toBe('alpha')
        expect(element.querySelector('#review-answer')?.hasAttribute('hidden')).toBe(true)
    })

    it('guards rapid reveal clicks and prevents advancing while the write is pending', async () => {
        const saved = deferred<VocabularyItemV1 | undefined>()
        const review = vi.fn(() => saved.promise)
        await render({ sample: () => Promise.resolve([word('alpha')]), review })
        await act(async () => {
            const reveal = button('Reveal answer')
            reveal.click()
            reveal.click()
        })
        expect(review).toHaveBeenCalledTimes(1)
        expect(button('Skip').disabled).toBe(true)
        expect(element.textContent).toContain('Recording review…')
        await act(async () => { saved.resolve(word('alpha', { reviewCount: 1 })) })
        await click('Finish round')
        expect(element.textContent).toContain('1 reviewed · 0 skipped')
    })

    it('advances one card when the same Skip control is invoked twice before rendering', async () => {
        const review = vi.fn(() => Promise.resolve(undefined))
        await render({ sample: () => Promise.resolve([word('alpha'), word('beta'), word('gamma')]), review })
        await act(async () => { const skip = button('Skip'); skip.click(); skip.click() })
        expect(element.querySelector('#review-term')?.textContent).toBe('beta')
        expect(document.activeElement?.id).toBe('review-term')
        expect(review).not.toHaveBeenCalled()
    })

    it('keeps the answer after a failed write, localizes the failure and retries explicitly', async () => {
        const review = vi.fn<() => Promise<VocabularyItemV1 | undefined>>()
            .mockRejectedValueOnce(new Error('private internal failure'))
            .mockResolvedValue(word('alpha', { reviewCount: 1 }))
        await render({ sample: () => Promise.resolve([word('alpha')]), review })
        await click('Reveal answer')
        expect(element.querySelector('#review-answer')?.textContent).toContain('Secret explanation for alpha')
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('review could not be recorded')
        expect(element.textContent).not.toContain('private')
        await click('Retry')
        expect(review).toHaveBeenCalledTimes(2)
        expect(element.querySelector('[role="alert"]')).toBeNull()
        await click('Finish round')
        expect(element.textContent).toContain('1 reviewed · 0 skipped')
    })

    it('lets a failed review be skipped without counting it as completed', async () => {
        await render({ sample: () => Promise.resolve([word('alpha')]), review: () => Promise.reject(new Error('write failed')) })
        await click('Reveal answer')
        await click('Skip')
        expect(element.textContent).toContain('0 reviewed · 1 skipped')
    })

    it('retries a failed sample and handles an empty vocabulary', async () => {
        const sample = vi.fn<() => Promise<VocabularyItemV1[]>>().mockRejectedValueOnce(new Error('read failed')).mockResolvedValue([])
        const review = vi.fn(() => Promise.resolve(undefined))
        await render({ sample, review })
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('Could not pick words')
        await click('Retry')
        expect(element.textContent).toContain('Your vocabulary is empty')
        await click('Check for saved words')
        expect(sample).toHaveBeenCalledTimes(3)
        expect(review).not.toHaveBeenCalled()
    })

    it('handles words deleted in another window without counting or recreating them', async () => {
        await render({ sample: () => Promise.resolve([word('deleted')]), review: () => Promise.resolve(undefined) })
        await click('Reveal answer')
        expect(element.textContent).toContain('This word was deleted')
        expect(element.textContent).not.toContain('Secret explanation')
        await click('Finish round')
        expect(element.textContent).toContain('0 reviewed · 1 skipped')
    })

    it('renders Chinese copy and stops the existing word reader when advancing or leaving', async () => {
        const onListen = vi.fn()
        const onStopListening = vi.fn()
        const onExit = vi.fn()
        await render({ sample: () => Promise.resolve([word('alpha'), word('beta')]), review: () => Promise.resolve(undefined) }, { onListen, onStopListening, onExit }, 'zh-CN')
        expect(element.textContent).toContain('第 1 / 2 个词')
        await click('朗读')
        expect(onListen).toHaveBeenCalledExactlyOnceWith(word('alpha'))
        await click('跳过')
        expect(onStopListening).toHaveBeenCalledExactlyOnceWith('alpha')
        await click('返回生词本')
        expect(onExit).toHaveBeenCalledTimes(1)
        expect(onStopListening).toHaveBeenLastCalledWith('beta')
        await act(async () => { root.render(null) })
        expect(onStopListening).toHaveBeenCalledTimes(2)
    })

    it('ignores a sampled deck that arrives after the client or component was replaced', async () => {
        const old = deferred<VocabularyItemV1[]>()
        await render({ sample: () => old.promise, review: () => Promise.resolve(undefined) })
        expect(element.textContent).toContain('Picking words')
        await render({ sample: () => Promise.resolve([word('new')]), review: () => Promise.resolve(undefined) })
        await act(async () => { old.resolve([word('old')]) })
        expect(element.querySelector('#review-term')?.textContent).toBe('new')
    })

    it('ignores a late review reply after a new round owner is mounted', async () => {
        const old = deferred<VocabularyItemV1 | undefined>()
        await render({ sample: () => Promise.resolve([word('old')]), review: () => old.promise })
        await click('Reveal answer')
        await render({ sample: () => Promise.resolve([word('new')]), review: () => Promise.resolve(undefined) })
        await act(async () => { old.resolve(word('old', { reviewCount: 1 })) })
        expect(element.querySelector('#review-term')?.textContent).toBe('new')
        expect(element.querySelector('#review-answer')?.hasAttribute('hidden')).toBe(true)
        await click('Skip')
        expect(element.textContent).toContain('0 reviewed · 1 skipped')
    })

    it('explains a saved word with an empty description after revealing', async () => {
        const item = word('alpha', { description: '' })
        await render({ sample: () => Promise.resolve([item]), review: () => Promise.resolve({ ...item, reviewCount: 1 }) })
        await click('Reveal answer')
        expect(element.textContent).toContain('No explanation was saved')
        await click('Finish round')
        expect(element.textContent).toContain('1 reviewed · 0 skipped')
    })

    it('follows the Markdown preference without restarting the round or recording the same answer twice', async () => {
        const item = word('alpha', { description: '**Bold explanation**' })
        const review = vi.fn(() => Promise.resolve({ ...item, reviewCount: 1 }))
        const client = { sample: () => Promise.resolve([item]), review }
        await render(client, { markdown: false })
        await click('Reveal answer')
        expect(element.querySelector('#review-answer .plain')?.textContent).toBe('**Bold explanation**')
        expect(element.querySelector('.ai-markdown')).toBeNull()
        await render(client, { markdown: true })
        expect(element.querySelector('.ai-markdown')?.textContent).toBe('**Bold explanation**')
        expect(review).toHaveBeenCalledTimes(1)
        await click('Finish round')
        expect(element.textContent).toContain('1 reviewed · 0 skipped')
    })
})
