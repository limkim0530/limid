import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountContextualLookupUi } from './mount-contextual-lookup-ui'
import type { ContextualLookupUiOptions, ContextualLookupUiHandle } from './contextual-lookup-ui-api'

let root: HTMLDivElement, field: HTMLTextAreaElement, mounted: ContextualLookupUiHandle | undefined
beforeEach(() => { vi.useFakeTimers(); root = document.createElement('div'); field = document.createElement('textarea'); document.body.append(root, field) })
afterEach(() => { mounted?.retire(); mounted = undefined; document.body.replaceChildren(); vi.useRealTimers() })
function panel() {
    let enabled = false
    const capture = vi.fn(), options: ContextualLookupUiOptions = { mode: 'panel', root, field, owner: {}, locale: 'en', current: () => true, canQuery: () => true,
        automatic: { get: () => enabled, capture } }
    mounted = mountContextualLookupUi(options)
    return { options, capture, enable: () => { enabled = true; mounted?.update(options) } }
}
describe('optional contextual DOM and native event boundaries', () => {
    it('keeps the source readable and page preview separate, with no command for an absent capability', () => {
        const options: Extract<ContextualLookupUiOptions, { mode: 'quick' }> = { mode: 'quick', root, owner: {}, locale: 'en',
            current: () => true, canQuery: () => true, onElements: vi.fn(),
            view: { text: 'The bank is open.', currentTerm: undefined, blocked: false, canQuery: true, speechAvailable: false, speaking: false,
                pageContext: null, normalizeRange: (start, end) => ({ start, end }), onComposition: vi.fn(), onQuery: () => true, onTranslate: vi.fn(), onListen: vi.fn() } }
        mounted = mountContextualLookupUi(options)
        const source = root.querySelector<HTMLTextAreaElement>('textarea')!, row = root.querySelector('.ai-card__lookup-actions')!
        const buttons = row.querySelectorAll<HTMLButtonElement>('button')
        expect(source.readOnly).toBe(true)
        expect(source.getAttribute('aria-label')).toBe('Original text (read only)')
        expect(source.value).toBe(options.view.text)
        expect(row.hasAttribute('hidden')).toBe(true)
        expect(buttons[0]?.disabled).toBe(true)
        expect(mounted.preview).toBeUndefined()
        const prepare = vi.fn(() => 'unavailable' as const), view = { ...options.view, pageContext: { prepare } }
        mounted.update({ ...options, owner: {}, view })
        expect(mounted.preview).toBeUndefined()
        mounted.retire()
        mounted = mountContextualLookupUi({ ...options, owner: {}, view, locale: 'zh-CN' })
        expect(root.querySelector('textarea')?.getAttribute('aria-label')).toBe('原文（只读）')
        expect(root.querySelector('.ai-card__lookup-actions')?.textContent).not.toContain('网页语境查词')
        expect(mounted.preview).toBeTypeOf('function')
        mounted.preview!(new MouseEvent('click'))
        expect(prepare).not.toHaveBeenCalled()
        mounted.retire()
        expect(root.children).toHaveLength(0)
    })
    it('offers the translation beside the lookup for every selection, a word as well as a phrase', () => {
        const onTranslate = vi.fn(), onQuery = vi.fn(() => true)
        const options: Extract<ContextualLookupUiOptions, { mode: 'quick' }> = { mode: 'quick', root, owner: {}, locale: 'en', current: () => true, canQuery: () => true, onElements: vi.fn(),
            view: { text: 'The bank is open.', currentTerm: undefined, blocked: false, canQuery: true, speechAvailable: false, speaking: false,
                normalizeRange: (start, end) => start === end ? undefined : { start, end }, onComposition: vi.fn(), onQuery, onTranslate, onListen: vi.fn() } }
        mounted = mountContextualLookupUi(options)
        const source = root.querySelector('textarea')!, [translate, query] = root.querySelectorAll<HTMLButtonElement>('.ai-card__lookup-actions button')
        const select = (start: number, end: number): void => { source.focus(); source.setSelectionRange(start, end); source.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight' })) }
        expect(translate!.closest('[hidden]')).not.toBeNull(); expect(translate!.disabled).toBe(true)
        for (const end of [8, 11]) { select(4, end); expect(translate!.closest('[hidden]')).toBeNull(); expect(translate!.disabled).toBe(false); expect(query!.disabled).toBe(false) }
        expect(translate!.textContent).toBe('Translate'); expect(query!.textContent).toBe('Look up'); expect(query!.title).toBe('Look up in the context of the sentence')
        // Focus on the button belongs to the selection, as on the other two.
        translate!.focus(); expect(source.selectionEnd - source.selectionStart).toBe(7); expect(translate!.closest('[hidden]')).toBeNull()
        mounted.update({ ...options, locale: 'zh-CN' }); expect(translate!.textContent).toBe('翻译'); expect(translate!.title).toBe('')
        expect(translate!.getAttribute('aria-label')).toBe('翻译选词'); expect(query!.title).toBe('结合句子语境查词'); expect(source.title).toBe('选词后可翻译或查词')
        expect(onTranslate).not.toHaveBeenCalled(); translate!.click(); expect(onTranslate).toHaveBeenCalledExactlyOnceWith({ start: 4, end: 11 }); expect(onQuery).not.toHaveBeenCalled()
    })
    it('enabling existing text and synthetic selection/pointer/key events never capture or submit', () => {
        const s = panel(); field.value = 'The bank is open.'; field.focus(); field.setSelectionRange(4, 8)
        s.enable()
        for (const name of ['pointerdown', 'pointerup']) {
            const event = new Event(name, { bubbles: true }); Object.assign(event, { button: 0, pointerId: 1, isPrimary: true }); field.dispatchEvent(event)
        }
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
        field.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
        field.dispatchEvent(new Event('select')); vi.runAllTimers()
        expect(s.capture).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
    })
    it('arms one automatic lookup for a Command selection of the original text, from where its first key started', () => {
        const added = vi.spyOn(field, 'addEventListener'), s = panel(), submit = vi.fn(() => true)
        // Unit intent input only: jsdom cannot make trusted key events.
        const key = (type: string, name: string, init: Partial<KeyboardEvent> = {}): void => {
            for (const [event, listener] of added.mock.calls) if (event === type && typeof listener === 'function') listener({ isTrusted: true, key: name, ...init } as KeyboardEvent)
        }
        s.capture.mockImplementation((from: HTMLTextAreaElement) => from.selectionStart === from.selectionEnd ? undefined
            : { key: `${from.selectionStart}-${from.selectionEnd}`, current: () => true, submit })
        field.value = 'The bank is open.'; field.focus(); field.setSelectionRange(4, 4); s.enable()
        const held = { metaKey: true, shiftKey: true }
        key('keydown', 'ArrowRight', held); field.setSelectionRange(4, 17)
        key('keydown', 'ArrowRight', held)
        key('keyup', 'Shift', { metaKey: true })
        vi.advanceTimersByTime(1000); expect(submit).not.toHaveBeenCalled()
        key('keyup', 'Meta')
        vi.advanceTimersByTime(499); expect(submit).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1); expect(submit).toHaveBeenCalledOnce()
    })
    it('preserves borrowed Panel value, selection and focus on update', () => {
        const s = panel(); field.value = 'The bank is open.'; field.focus(); field.setSelectionRange(4, 8)
        mounted!.update({ ...s.options, locale: 'zh-CN' })
        expect(field.value).toBe('The bank is open.'); expect([field.selectionStart, field.selectionEnd]).toEqual([4, 8]); expect(document.activeElement).toBe(field)
        expect(root.querySelector('input')).toBeNull()
    })
})
