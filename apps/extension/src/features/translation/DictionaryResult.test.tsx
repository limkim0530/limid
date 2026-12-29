import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseInlineSpeechDocument } from '@limid/core/speech'
import { LocaleProvider } from '../../i18n/react'
import { inlineDictionary } from '../../test-utils/inline-speech'
import { ResultViewContent } from './ResultViewContent'
import type { InlineSpeechControls } from './inline-speech-controls'

let root: Root, element: HTMLDivElement
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove() })
const renderer = ({ text }: { text: string }) => <div className="test-markdown">{text}</div>
async function render(text: string, completed: boolean, controls?: InlineSpeechControls, locale: 'en' | 'zh-CN' = 'en', truncated = false, targetLanguage: string | undefined = 'en') {
    await act(async () => root.render(<LocaleProvider locale={locale}><ResultViewContent text={text} status={completed ? 'completed' : 'streaming'}
        markdown={false} renderer={renderer} dictionary controls={controls} wordHover truncated={truncated} targetLanguage={targetLanguage} /></LocaleProvider>))
}
describe('dictionary rendering across request states', () => {
    it.each([false, true])('keeps the %s profile structure through completion and uses only real speech anchors and raw spans', async context => {
        const raw = inlineDictionary({ context }), document = parseInlineSpeechDocument(raw)!, onToggle = vi.fn()
        const controls: InlineSpeechControls = { document, disabled: false, onToggle }
        await render(raw.slice(0, raw.indexOf('Examples:')), false, controls)
        const term = element.querySelector('.dictionary-term'), section = element.querySelector('.dictionary-definition')
        expect(term?.textContent).toBe('run')
        expect(element.querySelector('[data-ai-word-text]')).toBeNull()
        expect(element.querySelector('.inline-speech')).toBeNull()
        await render(raw, false, controls)
        const examples = element.querySelector('.dictionary-examples')
        await render(raw, true, controls)
        expect(element.querySelector('.dictionary-term')).toBe(term)
        expect(element.querySelector('.dictionary-definition')).toBe(section)
        expect(element.querySelector('.dictionary-examples')).toBe(examples)
        expect(element.querySelectorAll('.inline-speech')).toHaveLength(document.anchors.length)
        expect(element.querySelector('.dictionary-phonetic [data-ai-result-text]')).not.toBeNull()
        expect(element.querySelector('.dictionary-phonetic [data-ai-word-text]')).toBeNull()
        for (const span of element.querySelectorAll<HTMLElement>('[data-result-start]')) expect(raw.slice(Number(span.dataset.resultStart), Number(span.dataset.resultEnd))).toBe(span.textContent)
        for (const [index, button] of element.querySelectorAll<HTMLButtonElement>('.inline-speech').entries()) {
            await act(async () => button.click())
            expect(onToggle.mock.calls[index]?.[0]).toBe(document.anchors[index])
        }
        await render(raw, true, controls, 'zh-CN')
        expect(element.textContent).toContain(context ? 'Meaning in context' : 'Original form: ')
        await render(raw, true, controls, 'en', false, 'zh-Hans')
        expect(element.textContent).toContain(context ? '语境释义' : '原形：')
        expect(element.querySelector('.dictionary-term')?.textContent).toBe('run')
    })
    it.each([
        ['zh-CN', 'en', 'Meaning in context', 'Examples'], ['en', 'zh-Hans', '语境释义', '例句'],
        ['en', 'zh-Hant', '語境釋義', '例句'], ['zh-CN', 'ja-JP', '文脈での意味', '例文'], ['en', 'fr-CA', 'Sens en contexte', 'Exemples'],
        ['zh-CN', 'auto', 'Meaning in context', 'Examples'],
    ] as const)('keeps %s UI and %s content independent through streaming, completion and locale changes', async (locale, target, heading, examples) => {
        const raw = inlineDictionary({ context: true })
        await render(raw.slice(0, raw.indexOf('Examples:')), false, undefined, locale, false, target)
        expect(element.querySelector('.dictionary-definition h3')?.textContent).toBe(heading)
        expect(element.querySelector('.dictionary-definition')?.getAttribute('aria-label')).toBe(heading)
        await render(raw, true, undefined, locale, false, target)
        expect(element.querySelector('.dictionary-examples')?.getAttribute('aria-label')).toBe(examples)
        await render(raw, true, undefined, locale === 'en' ? 'zh-CN' : 'en', false, target)
        expect(element.querySelector('.dictionary-definition h3')?.textContent).toBe(heading)
        for (const span of element.querySelectorAll<HTMLElement>('[data-result-start]')) expect(raw.slice(Number(span.dataset.resultStart), Number(span.dataset.resultEnd))).toBe(span.textContent)
    })
    it.each([['en', false, 'Etymology', 'Examples'], ['zh-Hans', true, '词源', '例句']] as const)('shows the word origin above the examples and names both for %s (origin last in the text: %s)', async (target, originLast, origin, examples) => {
        await render(inlineDictionary({ originLast }), true, undefined, 'en', false, target)
        const etymology = element.querySelector('.dictionary-etymology')!, box = element.querySelector('.dictionary-examples')!
        expect(etymology.nextElementSibling).toBe(box)
        expect(etymology.querySelector('h3')?.textContent).toBe(origin)
        expect(box.firstElementChild?.tagName).toBe('H3')
        expect(box.firstElementChild?.textContent).toBe(examples)
        expect(box.querySelectorAll(':scope > div')).toHaveLength(3)
    })
    it('shows the part of speech at the start of a meaning as a label, in any language and only there', async () => {
        const meanings = '[verb] to understand [formal] / 理解\n[名词] understanding\n[ phrasal verb ] to get [sth]\nplain line\n[] empty\n[' + 'long '.repeat(12) + '] prose\n[noun'
        const raw = `Word: 理解\n\nMeanings:\n${meanings}\n\nExamples:\n\n1. [verb] 我理解你。`
        for (const complete of [false, true]) {
            await render(raw, complete)
            expect([...element.querySelectorAll('.dictionary-pos')].map(label => label.textContent)).toEqual(['verb', '名词', 'phrasal verb'])
            const definition = element.querySelector('.dictionary-definition p')!
            expect(definition.textContent).toBe(meanings.replace('[verb] to', 'verb to').replace('[名词]', '名词').replace('[ phrasal verb ]', 'phrasal verb'))
            // A label is not a word to look up; every other part stays one text node with its place in the original.
            expect(definition.querySelectorAll('.dictionary-pos[data-ai-word-text], .dictionary-pos [data-ai-word-text]')).toHaveLength(0)
            for (const span of element.querySelectorAll<HTMLElement>('[data-result-start]')) {
                expect(raw.slice(Number(span.dataset.resultStart), Number(span.dataset.resultEnd))).toBe(span.textContent)
                expect(span.childNodes).toHaveLength(1)
            }
        }
        await render(inlineDictionary({ context: true }).replace('Move quickly.', '[verb] Move quickly.'), true)
        expect(element.querySelector('.dictionary-pos')).toBeNull()
    })
    it('preserves an unfinished label verbatim and falls back with stable dictionary typography for malformed or truncated results', async () => {
        const raw = 'Word: run\n\nMean'
        await render(raw, false)
        expect(element.querySelector('.dictionary-tail')?.textContent).toBe('Mean')
        await render(raw, true)
        expect(element.querySelector('.dictionary-result')).toBeNull()
        expect(element.querySelector('.dictionary-fallback .plain')?.textContent).toBe(raw)
        const complete = inlineDictionary()
        await render(complete, true, undefined, 'en', true)
        expect(element.querySelector('.dictionary-fallback .plain')?.textContent).toBe(complete)
        expect(element.querySelector('.inline-speech')).toBeNull()
    })
    it('renders bracketless phonetic dictionary entries as structured cards with speech anchors', async () => {
        const raw = [
            'Word: 原生',
            '',
            'Chinese (Mandarin) · /yuánshēng/',
            '',
            'Meanings:',
            '[adjective] Native / 本土的',
            '',
            'Examples:',
            '',
            '1. 这种植物原生于热带地区。',
            '',
            '    Translation: This plant is native to tropical regions.',
            '',
            'Etymology:',
            '原 means original and 生 means born.',
        ].join('\n')
        const document = parseInlineSpeechDocument(raw)!
        const onToggle = vi.fn()
        await render(raw, true, { document, disabled: false, onToggle }, 'zh-CN', false, 'en')
        expect(element.querySelector('.dictionary-fallback')).toBeNull()
        expect(element.querySelector('.dictionary-term')?.textContent).toBe('原生')
        expect(element.querySelector('.dictionary-phonetic')?.textContent).toBe('Chinese (Mandarin) · /yuánshēng/')
        expect(element.querySelector('.dictionary-examples')?.textContent).toContain('这种植物原生于热带地区。')
        expect(element.querySelector('.dictionary-etymology')?.textContent).toContain('原 means original')
        expect(element.querySelectorAll('.inline-speech')).toHaveLength(2)
    })

    it('renders technical characters, format drift and degraded tail inside dictionary-result without falling back or executing HTML', async () => {
        const raw = [
            'Word：single entry',
            '[English] · /ˈsɪŋ.ɡəl ˈɛn.tri/',
            'Meaning in context:',
            'A single entry with $HOME, Array<T>, and <script>literal</script>.',
            'Sentence meaning:',
            '每个压缩包包含 codex-x86_64-unknown-linux-musl，参见 https://example.com/a_b。',
            'Examples:',
            '1. Inspect `codex-x86_64-unknown-linux-musl` directly.',
            '  Translation: 直接检查 `codex-x86_64-unknown-linux-musl`。',
            'Note: Extra closing remark.',
        ].join('\n')
        const document = parseInlineSpeechDocument(raw)!
        const onToggle = vi.fn()
        await render(raw, true, { document, disabled: false, onToggle }, 'zh-CN', false, 'zh-Hans')
        expect(element.querySelector('.dictionary-fallback')).toBeNull()
        expect(element.querySelector('script')).toBeNull()
        expect(element.querySelector('.dictionary-term')?.textContent).toBe('single entry')
        expect(Array.from(element.querySelectorAll('.dictionary-definition h3')).map(h => h.textContent)).toEqual(['语境释义', '句意'])
        expect(element.querySelector('.dictionary-tail')?.textContent).toBe('Note: Extra closing remark.')
        expect(element.querySelectorAll('.inline-speech')).toHaveLength(2)
        for (const span of element.querySelectorAll<HTMLElement>('[data-result-start]')) {
            expect(raw.slice(Number(span.dataset.resultStart), Number(span.dataset.resultEnd))).toBe(span.textContent)
        }
    })
})
