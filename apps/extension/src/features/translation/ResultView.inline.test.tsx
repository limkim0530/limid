import { parseInlineSpeechDocument, type InlineSpeechAnchor } from '@limid/core/speech'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { inlineDictionary, inlineExamples } from '../../test-utils/inline-speech'
import { inlineSpeechAnchors } from '../markdown/inline-speech-anchors'
import { lexMarkdown, type MarkdownToken } from '../markdown/lex-markdown'
import { createMarkdownView } from '../markdown/MarkdownView'
import { ResultView } from './ResultView'
import type { InlineSpeechControls } from './inline-speech-controls'
import type { TranslationViewState } from './use-translation'

const MarkdownView = createMarkdownView({ lex: lexMarkdown })
type List = Extract<MarkdownToken, { type: 'list' }>
type Paragraph = Extract<MarkdownToken, { type: 'paragraph' }>
let root: Root
let element: HTMLDivElement
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove() })

async function render(raw: string, markdown: boolean, controls?: InlineSpeechControls, status: TranslationViewState['status'] = 'completed', locale: 'en' | 'zh-CN' = 'en') {
    await act(async () => root.render(<LocaleProvider locale={locale}><ResultView text={raw} status={status} markdown={markdown} renderer={MarkdownView} controls={controls} /></LocaleProvider>))
}

describe('raw and Markdown inline result controls', () => {
    it.each(['\n', '\r\n', '\r'])('keeps all plain text and maps only original paragraphs with %j', async (newline) => {
        const raw = ('\n' + inlineDictionary() + '\n').replaceAll('\n', newline)
        const document = parseInlineSpeechDocument(raw)!
        const onToggle = vi.fn<(anchor: InlineSpeechAnchor) => void>()
        const controls = { document, disabled: false, onToggle }
        await render(raw, false, controls)
        expect(element.textContent).toBe(raw)
        expect(element.querySelectorAll('button')).toHaveLength(4)
        await act(async () => element.querySelectorAll<HTMLButtonElement>('button')[2]!.click())
        expect(onToggle).toHaveBeenCalledWith(document.anchors[2])
        await render(raw, true, controls)
        const paragraphs = element.querySelectorAll('li p')
        expect(paragraphs).toHaveLength(6)
        expect(element.querySelectorAll('button')).toHaveLength(4)
        for (let i = 0; i < 6; i += 1) expect(paragraphs[i]!.querySelectorAll('button')).toHaveLength(i % 2 === 0 ? 1 : 0)
        const wordButton = element.querySelector<HTMLButtonElement>('button')!
        expect(wordButton.parentElement?.textContent).toBe('[English] · /rʌn/')
        expect(wordButton.getAttribute('aria-label')).toBe('Read word: run')
        expect(element.querySelector('button svg')?.textContent).toBe('')
    })

    it('keeps translation ten in its item and keeps duplicate sentences as separate buttons', async () => {
        const raw = inlineDictionary({ sentences: Array.from({ length: 10 }, () => 'Same (original) sentence.') })
        const document = parseInlineSpeechDocument(raw)!
        await render(raw, true, { document, disabled: false, onToggle: () => undefined })
        const items = element.querySelectorAll('ol li')
        expect(items).toHaveLength(10)
        expect(element.querySelectorAll('button')).toHaveLength(11)
        for (const item of items) {
            expect(item.querySelectorAll('p')).toHaveLength(2)
            expect(item.querySelectorAll('button')).toHaveLength(1)
            expect(item.querySelector('p:last-child')?.textContent?.trim()).toBe('Translation: Same (original) sentence.')
        }
        expect(items[9]!.querySelector('button')?.getAttribute('aria-label')).toBe('Read example 10: Same (original) sentence.')
    })

    it.each([inlineExamples, inlineDictionary({ ipa: '', translations: false }), inlineDictionary({ context: true })])('maps every supported profile', async (raw) => {
        const document = parseInlineSpeechDocument(raw)!
        for (const markdown of [false, true]) {
            await render(raw, markdown, { document, disabled: false, onToggle: () => undefined })
            expect(element.querySelectorAll('button')).toHaveLength(document.anchors.length)
        }
    })

    it('localizes pressed/disabled controls, limits only label preview, and preserves mouse focus', async () => {
        const sentence = '𠮷'.repeat(90) + ' (with punctuation).'
        const raw = inlineDictionary({ sentences: [sentence] })
        const document = parseInlineSpeechDocument(raw)!
        const onToggle = vi.fn<(anchor: InlineSpeechAnchor) => void>()
        const controls = { document, disabled: false, activeId: document.anchors[1]!.id, onToggle }
        await render(raw, false, controls, 'completed', 'zh-CN')
        const button = element.querySelectorAll<HTMLButtonElement>('button')[1]!
        expect(button.getAttribute('aria-pressed')).toBe('true')
        expect(button.getAttribute('aria-label')).toBe('停止朗读例句 1')
        const input = globalThis.document.createElement('input')
        element.append(input)
        input.focus()
        const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        button.dispatchEvent(mouse)
        expect(mouse.defaultPrevented).toBe(true)
        expect(globalThis.document.activeElement).toBe(input)
        await act(async () => button.click())
        expect(onToggle.mock.calls[0]?.[0].text).toBe(sentence)
        await render(raw, false, { ...controls, activeId: undefined, disabled: true })
        const disabled = element.querySelectorAll<HTMLButtonElement>('button')[1]!
        expect(disabled.disabled).toBe(true)
        expect(disabled.getAttribute('aria-label')).toBe('Read example 1: ' + '𠮷'.repeat(80) + '…')
        expect(disabled.title).toBe('Read example 1: ' + sentence)
    })

    it.each(['idle', 'connecting', 'streaming', 'cancelled', 'failed'] as const)('does not add controls to %s text', async (status) => {
        const raw = inlineDictionary()
        const controls = { document: parseInlineSpeechDocument(raw)!, disabled: false, onToggle: () => undefined }
        await render(raw, true, controls, status)
        expect(element.querySelector('button')).toBeNull()
    })

    it.each(['**bold**', '[link](https://example.com)', '<img src=x onerror=secret()>', '`code`', '$x$', '> quote', '| table |'])('ordinary rendering preserves safe fallback for %s', async (bad) => {
        const raw = inlineExamples.replace('Bonjour (mon ami).', bad)
        expect(parseInlineSpeechDocument(raw)).toBeUndefined()
        await render(raw, true)
        expect(element.querySelector('button, img, script')).toBeNull()
        expect(element.textContent).toBeTruthy()
    })
})

describe('token mapping is all or nothing', () => {
    it('accepts explicit breaks in unanchored definitions without moving the original speech ranges', () => {
        const raw = inlineDictionary(), tokens = lexMarkdown(raw), document = parseInlineSpeechDocument(raw)!
        const multiline = tokens.find(token => token.type === 'paragraph' && (token as Paragraph).text.includes('\n')) as Paragraph
        expect(multiline.tokens.some(token => token.type === 'br')).toBe(true)
        const anchors = inlineSpeechAnchors(tokens, raw, document)!
        expect(anchors.size).toBe(document.anchors.length)
        for (const anchor of anchors.values()) expect(raw.slice(anchor.start, anchor.end)).toBe(anchor.text)
        expect(anchors.has(multiline)).toBe(false)
    })

    it.each(['wrong start', 'nested link', 'same text in translation', 'missing item', 'extra paragraph'])('rejects %s instead of searching other leaves', (change) => {
        const raw = inlineDictionary()
        const tokens = lexMarkdown(raw)
        const document = parseInlineSpeechDocument(raw)!
        const list = tokens.find(token => token.type === 'list') as List
        if (change === 'wrong start') list.start = 2
        if (change === 'missing item') list.items.pop()
        const item = list.items[0]!
        const first = item.tokens.find(token => token.type === 'paragraph') as Paragraph
        if (change === 'nested link') first.tokens = [{ type: 'link', raw: first.text, text: first.text, href: 'https://example.com', tokens: first.tokens }]
        if (change === 'same text in translation') {
            first.text = 'Unrelated text.'
            first.tokens = [{ type: 'text', text: first.text, raw: first.text }]
        }
        if (change === 'extra paragraph') item.tokens.push({ type: 'paragraph', raw: 'Extra', text: 'Extra', tokens: [{ type: 'text', raw: 'Extra', text: 'Extra' }] })
        expect(inlineSpeechAnchors(tokens, raw, document)).toBeUndefined()
    })

    it('does not map lexer fallback, stale offsets or text nested in a blockquote', () => {
        const raw = inlineDictionary()
        const document = parseInlineSpeechDocument(raw)!
        const fallback: MarkdownToken[] = [{ type: 'paragraph', raw, text: raw, tokens: [{ type: 'text', raw, text: raw }] }]
        expect(inlineSpeechAnchors(fallback, raw, document)).toBeUndefined()
        expect(inlineSpeechAnchors(lexMarkdown(raw), raw + 'different', { ...document, anchors: document.anchors.map(anchor => ({ ...anchor, start: anchor.start + 1 })) })).toBeUndefined()
        const nested: MarkdownToken[] = [{ type: 'blockquote', raw, text: raw, tokens: lexMarkdown(raw) }]
        expect(inlineSpeechAnchors(nested, raw, document)).toBeUndefined()
    })
})
