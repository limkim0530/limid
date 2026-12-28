import { lexMarkdown } from '../markdown/lex-markdown'
import { defaultActions, type SettingsProjectionV1, type TranslationResolution, type TranslationStartMessageV1, type WorkbenchRequest } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationCompletion, TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import type { SelectionWritebackResult } from '../selection/selection-writeback'
import { QuickTranslationRoot, type QuickTranslationRootProps } from './QuickTranslationRoot'

const settingsListeners = vi.hoisted(() => [] as ((projection: SettingsProjectionV1) => void)[])
vi.mock('../../platform/chrome/runtime/settings-notifications', () => ({ subscribeSettingsProjection: (listener: (projection: SettingsProjectionV1) => void) => { settingsListeners.push(listener); return () => undefined } }))

const projection: SettingsProjectionV1 = {
    version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'p1', defaultModelId: 'model',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'zh-Hans' },
    speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false },
}
const resolution: TranslationResolution = { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, outputRenderingFormat: 'inherit' as const, providerId: 'p1', modelId: 'model', actionId: 'translate', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] }

let root: Root
let element: HTMLDivElement
let props: QuickTranslationRootProps
let callbacks: TranslationStreamHandlers[]
let inputs: TranslationStartMessageV1['payload'][]
const cancel = vi.fn()
const close = vi.fn()
const replace = vi.fn<(text: string) => Promise<SelectionWritebackResult>>()
const handoff = vi.fn<(request: WorkbenchRequest) => void>()

beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    callbacks = []
    inputs = []
    settingsListeners.length = 0
    vi.clearAllMocks()
    replace.mockResolvedValue({ ok: true })
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    props = {
        selection: { text: 'Original sentence.', capturedAt: 1, rect: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 } },
        translation: { start: (input, handlers) => { inputs.push(input); callbacks.push(handlers); return { requestId: String(inputs.length), cancel } }, dispose: vi.fn() },
        runtime: { getSettingsProjection: async () => projection, getSitePolicy: async () => failOpenSitePolicy(), openOptions: async () => undefined, startRegionCapture: async () => undefined, setCardPosition: async () => undefined },
        workbench: createWorkbenchClient(async (request) => { handoff(request); return { version: 1, type: 'ok' } }),
        vocabulary: { collect: vi.fn(), lookup: async () => undefined, forget: async () => undefined },
        speech: { available: false, voices: async () => [], speak: async () => undefined, cancel: vi.fn() },
        onClose: close, writeback: { available: () => true, subscribe: () => () => undefined, replace, revoke: vi.fn() },
    }
})

afterEach(async () => { await act(async () => { root.unmount() }); element.remove() })

async function render(locale: 'en' | 'zh-CN' = 'en') {
    await act(async () => { root.render(<LocaleProvider locale={locale}><QuickTranslationRoot {...props} /></LocaleProvider>) })
}

function button(text: string): HTMLButtonElement {
    const found = Array.from(element.querySelectorAll('button')).find(node => node.textContent === text || node.getAttribute('aria-label') === text || text === 'Retry' && node.getAttribute('aria-label') === 'Translate again')
    if (!found) throw new Error(`Missing button: ${text}`)
    return found
}

async function complete(result: TranslationCompletion = { text: '**Polished** result.' }, resolved: TranslationResolution = resolution) {
    await act(async () => { callbacks.at(-1)!.onResolved?.(resolved); callbacks.at(-1)!.onCompleted(result) })
}

describe('Quick result language notes', () => {
    it.each([
        ['ambiguous', ''],
        ['detection-failed', 'Local language detection was unavailable.'],
    ] as const)('shows only the independent reason for %s', async (reason, expected) => {
        await render()
        await complete({ text: 'Result' }, { ...resolution, language: { ...resolution.language, reason } })
        expect(element.querySelector('.ai-card__feedback')?.textContent).toBe(expected)
    })
})

describe('Site model', () => {
    const chosen: SettingsProjectionV1 = { ...projection, defaultProviderId: 'p2', defaultProviderName: 'Second provider', defaultModelId: 'large-model', pageModel: 'set' }
    const note = () => element.querySelector('.ai-card__site-model')?.textContent
    it.each(['standard', 'compact'] as const)('names the site model in %s cards, and nothing when the site chose none', async (layout) => {
        props.layout = layout
        props.runtime.getSettingsProjection = async () => chosen
        await render()
        await complete({ text: 'Result' })
        expect(inputs[0]).toMatchObject({ providerId: 'p2', modelId: 'large-model' })
        expect(note()).toBe('Site model: Second provider · large-model')
        // Messages and the selection bar concern the text, so the model comes after both.
        expect(element.querySelector('.ai-card__body')?.lastElementChild?.className).toContain('ai-card__site-model')
        await render('zh-CN')
        expect(note()).toBe('本站模型：Second provider · large-model')
        const { pageModel: _pageModel, ...inherited } = chosen
        props.runtime.getSettingsProjection = async () => inherited
        await act(async () => { button('重新翻译').click() })
        await complete({ text: 'Result' })
        expect(inputs).toHaveLength(2)
        expect(note()).toBeUndefined()
    })
    it('sends nothing for a deleted site model, hands its IDs over and recovers on Retry', async () => {
        props.speech.speak = vi.fn(async () => undefined)
        const { defaultProviderName: _name, ...rest } = chosen
        const missing: SettingsProjectionV1 = { ...rest, pageModel: 'missing' }
        props.runtime.getSettingsProjection = async () => missing
        props.runtime.openOptions = vi.fn(async () => undefined)
        await render()
        expect(inputs).toEqual([])
        expect(vi.spyOn(props.speech, 'speak')).not.toHaveBeenCalled()
        expect(element.querySelector('[role=alert]')?.textContent).toContain('The provider or model chosen for this site no longer exists')
        expect(note()).toBeUndefined()
        await act(async () => { button('Open settings').click() })
        expect(vi.spyOn(props.runtime, 'openOptions')).toHaveBeenCalledOnce()
        await act(async () => { button('Open in side panel').click() })
        expect(handoff.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { text: 'Original sentence.', providerId: 'p2', modelId: 'large-model', result: '' } })
        props.runtime.getSettingsProjection = async () => projection
        await act(async () => { element.querySelector<HTMLButtonElement>('.ai-card__recovery button')!.click() })
        expect(inputs).toHaveLength(1)
        expect(inputs[0]).toMatchObject({ text: 'Original sentence.', providerId: 'p1', modelId: 'model' })
        expect(element.querySelector('[role=alert]')).toBeNull()
    })
})

describe('Quick UI writeback', () => {
    it.each(defaultActions().map((action, index) => ({ ...action, chinese: ['翻译', '润色', '总结', '分析', '趣味短文', '逐词造句'][index]! })))('updates the $id control label without changing the current task or issuing a new request', async action => {
        props.speech.speak = vi.fn(async () => undefined)
        props.runtime.getSettingsProjection = vi.fn(async () => ({ ...projection, pageAction: { id: action.id, name: action.name } }))
        await render()
        await complete({ text: 'Raw **result**' }, { ...resolution, actionId: action.id })
        const input = inputs[0]
        const selected = element.querySelector<HTMLButtonElement>('.ai-card__picker')!
        selected.focus()
        expect(selected.textContent).toBe(action.name)
        await render('zh-CN')
        expect(selected.textContent).toBe(action.chinese)
        expect(selected.dataset.value).toBe(action.id)
        expect(document.activeElement).toBe(selected)
        expect(element.querySelector('.ai-card__text')?.textContent).toBe('Raw **result**')
        expect(inputs).toEqual([input])
        expect(vi.spyOn(props.runtime, 'getSettingsProjection')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.vocabulary, 'collect')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.speech, 'speak')).not.toHaveBeenCalled()
    })
    it.each(['standard', 'compact'] as const)('shows completed history warnings in %s cards without hiding usable output', async (layout) => {
        props.layout = layout
        await render('zh-CN')
        await complete({ text: '仍可使用的结果', historyWarning: 'history-capacity' })
        expect(element.querySelector('.history-save-warning[role="status"]')?.textContent).toContain('这次结果没有保存')
        expect(element.querySelector('.ai-card__text')?.textContent).toContain('仍可使用的结果')
        expect(element.querySelector('.ai-card__error')).toBeNull()
    })
    it('clears old save warnings while preparing a retry and excludes them from the handoff', async () => {
        await render()
        await complete({ text: 'usable', historyWarning: 'history-failed' })
        expect(element.querySelector('.history-save-warning')?.textContent).toContain('You can still copy the result.')
        await act(async () => { button('Open in side panel').click() })
        expect(handoff.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { result: 'usable' } })
        expect(handoff.mock.calls.at(-1)?.[0]).not.toHaveProperty('payload.historyWarning')
        let resolve!: (value: SettingsProjectionV1) => void
        props.runtime.getSettingsProjection = () => new Promise((done) => { resolve = done })
        await act(async () => { button('Retry').click() })
        expect(element.querySelector('.history-save-warning')).toBeNull()
        await act(async () => { resolve(projection) })
        expect(element.querySelector('.history-save-warning')).toBeNull()
    })
    it.each([true, false])('includes known %s truncation in the side panel handoff', async (truncated) => {
        await render()
        await complete({ text: 'Transferred result', ...(truncated ? { truncated: true as const } : {}) })
        await act(async () => { button('Open in side panel').click() })
        expect(handoff.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'workbench.handoff', payload: { outputRenderingFormat: 'inherit' as const, result: 'Transferred result', resultTruncated: truncated, status: 'completed' } })
    })

    it('marks a handoff cropped at the snapshot limit as truncated', async () => {
        await render()
        await complete({ text: 'x'.repeat(400_001) })
        await act(async () => { button('Open in side panel').click() })
        expect(handoff.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { result: 'x'.repeat(400_000), resultTruncated: true } })
    })

    it('uses the page language and action, preserves explicit switching and re-reads defaults on retry', async () => {
        let pageAction = { id: 'analyze', name: 'Analyze' }
        props.runtime.getSettingsProjection = async () => ({ ...projection, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' }, pageAction })
        await render()
        expect(inputs).toHaveLength(1)
        expect(inputs[0]).toMatchObject({ actionId: 'analyze', sourceLanguage: 'en', targetLanguage: 'ja' })
        const picker = element.querySelector<HTMLButtonElement>('.ai-card__picker')!
        expect(picker.dataset.value).toBe('analyze')
        expect(picker.textContent).toContain('Analyze')
        await complete({ text: 'Analysis result' }, { ...resolution, actionId: 'analyze' })
        expect(button('Write at cursor').disabled).toBe(false)
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__picker')!.click())
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__menu [data-value="polish"]')!.click())
        expect(inputs.at(-1)?.actionId).toBe('polish')
        await complete({ text: 'Edited' }, { ...resolution, actionId: 'polish' })
        pageAction = { id: 'summarize', name: 'Summarize' }
        await act(async () => { button('Retry').click() })
        expect(inputs.at(-1)?.actionId).toBe('polish')
    })

    it('uses the original card action on refresh after the site default changes', async () => {
        let action = { id: 'analyze', name: 'Analyze' }
        props.runtime.getSettingsProjection = async () => ({ ...projection, pageAction: action })
        delete props.writeback
        await render()
        await complete({ text: 'Analysis' }, { ...resolution, actionId: 'analyze' })
        action = { id: 'summarize', name: 'Summarize' }
        expect(inputs).toHaveLength(1)
        await act(async () => { button('Retry').click() })
        expect(inputs.at(-1)).toMatchObject({ actionId: 'analyze', forceRefresh: true })
    })
    it('shows the write button only while the page has an editable caret, without moving focus on press', async () => {
        let caret = false
        const listeners = new Set<() => void>()
        props.writeback = { available: () => caret, subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, replace, revoke: vi.fn() }
        await render()
        await complete()
        expect(element.querySelector('.ai-card__write')).toBeNull()
        caret = true
        await act(async () => { for (const listener of listeners) listener() })
        const write = button('Write at cursor')
        expect(write.disabled).toBe(false)
        expect(write.classList.contains('ai-btn--icon')).toBe(true)
        expect(write.title).toBe('Write at cursor')
        expect(write.textContent).toBe('')
        const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        write.dispatchEvent(press)
        expect(press.defaultPrevented).toBe(true)
        caret = false
        await act(async () => { for (const listener of listeners) listener() })
        expect(element.querySelector('.ai-card__write')).toBeNull()
        expect(replace).not.toHaveBeenCalled()
    })

    it('omits editing actions without a Kernel writeback target', async () => {
        delete props.writeback
        await render()
        await complete()
        expect(element.querySelector<HTMLButtonElement>('.ai-card__picker')).not.toBeNull()
        expect(element.textContent).not.toContain('Write at cursor')
    })

    it('only enables complete nonempty results and submits the raw Markdown once', async () => {
        let resolve!: (result: SelectionWritebackResult) => void
        replace.mockImplementation(() => new Promise((done) => { resolve = done }))
        await render()
        expect(button('Write at cursor').disabled).toBe(true)
        await act(async () => { callbacks[0]!.onDelta('partial') })
        expect(button('Write at cursor').disabled).toBe(true)
        await complete()
        expect(button('Write at cursor').disabled).toBe(false)
        await act(async () => { button('Write at cursor').click(); button('Write at cursor').click() })
        expect(replace).toHaveBeenCalledExactlyOnceWith('**Polished** result.')
        expect(button('Writing…').disabled).toBe(true)
        expect(button('Retry').disabled).toBe(true)
        expect(button('Open in side panel').disabled).toBe(true)
        await act(async () => { resolve({ ok: true }) })
        expect(close).toHaveBeenCalledTimes(1)
    })

    it.each(['failed', 'cancelled', 'truncated', 'dictionary', 'empty'])('prevents writing a %s result', async (kind) => {
        await render()
        await act(async () => {
            callbacks[0]!.onDelta('partial')
            if (kind === 'failed') callbacks[0]!.onFailed({ code: 'STREAM_INTERRUPTED', message: 'failed', retryable: true })
            else if (kind === 'cancelled') callbacks[0]!.onCancelled()
            else {
                callbacks[0]!.onResolved?.({ ...resolution, ...(kind === 'dictionary' ? { dictionary: true as const } : {}) })
                callbacks[0]!.onCompleted({ text: kind === 'empty' ? '  ' : 'result', ...(kind === 'truncated' ? { truncated: true as const } : {}) })
            }
        })
        expect(button('Write at cursor').disabled).toBe(true)
        await act(async () => { button('Write at cursor').click() })
        expect(replace).not.toHaveBeenCalled()
    })

    it('switches action, cancels the old stream, ignores late completion and hands off the correct action', async () => {
        await render()
        const old = callbacks[0]!
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__picker')!.click())
        await act(async () => element.querySelector<HTMLButtonElement>('.ai-card__menu [data-value="polish"]')!.click())
        expect(cancel).toHaveBeenCalledTimes(1)
        expect(inputs.map((input) => input.actionId)).toEqual(['translate', 'polish'])
        await act(async () => { old.onCompleted({ text: 'stale translation' }) })
        expect(element.textContent).not.toContain('stale translation')
        expect(button('Write at cursor').disabled).toBe(true)
        await complete({ text: 'Polished result.' }, { ...resolution, actionId: 'polish' })
        await act(async () => { button('Open in side panel').click() })
        expect(handoff).toHaveBeenCalledTimes(1)
        expect(handoff.mock.calls[0]?.[0]).toMatchObject({ type: 'workbench.handoff', payload: { actionId: 'polish', result: 'Polished result.' } })
    })

    it('keeps a failed replacement result readable and localizes its reason', async () => {
        replace.mockResolvedValue({ ok: false, reason: 'unavailable' })
        await render('zh-CN')
        await complete()
        await act(async () => { button('写入光标处').click() })
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('光标已不在可编辑区域')
        expect(element.textContent).toContain('**Polished** result.')
        expect(close).not.toHaveBeenCalled()
        expect(button('复制').disabled).toBe(false)
    })

    it('explains a selection the kernel cut, in the interface language, and still hands off the cut text', async () => {
        delete props.writeback
        props.truncated = true
        await render()
        expect([...element.querySelectorAll('[role="status"]')].map(node => node.textContent)).toContain('The selection is long; only the first 20,000 characters were translated.')
        await complete()
        await act(async () => { button('Open in side panel').click() })
        expect(handoff.mock.calls[0]?.[0]).toMatchObject({ payload: { text: 'Original sentence.' } })
        await act(async () => { root.render(<LocaleProvider locale="zh-CN"><QuickTranslationRoot {...props} /></LocaleProvider>) })
        expect(element.querySelector('[role="status"]')?.textContent).toBe('选区较长，只翻译了前 20,000 个字符。')
    })

    it('renders only the result, its notices and the error actions in the compact layout', async () => {
        delete props.writeback
        props.layout = 'compact'
        props.runtime.getSettingsProjection = async () => ({ ...projection, hasDefaultProvider: false })
        await render()
        expect(element.querySelector('.ai-card__source')).toBeNull()
        expect(element.querySelector('[data-code="CONFIG_INVALID"]')).not.toBeNull()
        expect(button('Open settings')).toBeDefined()
        expect(Array.from(element.querySelectorAll('button')).map((node) => node.textContent)).toEqual(['Translate', 'Retry', 'Open settings'])
    })

    it('offers Retry in the compact layout once the settings changed, even after an error that a plain retry cannot fix', async () => {
        delete props.writeback
        props.layout = 'compact'
        let configured = false
        props.runtime.getSettingsProjection = async () => ({ ...projection, hasDefaultProvider: configured })
        await render()
        expect(Array.from(element.querySelectorAll('button')).map((node) => node.textContent)).toEqual(['Translate', 'Retry', 'Open settings'])
        configured = true
        // The first push is the current projection; the second carries a changed settings version.
        await act(async () => { for (const listener of settingsListeners) { listener(projection); listener({ ...projection, revision: 1 }) } })
        expect(element.textContent).toContain('Settings updated.')
        await act(async () => { button('Retry').click() })
        expect(inputs).toHaveLength(1)
    })

    it('does not close a later card when an unmounted card receives a delayed reply', async () => {
        let resolve!: (result: SelectionWritebackResult) => void
        replace.mockImplementation(() => new Promise((done) => { resolve = done }))
        await render()
        await complete()
        await act(async () => { button('Write at cursor').click() })
        await act(async () => { root.render(<div>another card</div>) })
        await act(async () => { resolve({ ok: true }) })
        expect(close).not.toHaveBeenCalled()
        expect(element.textContent).toBe('another card')
    })
})


describe('Quick result format provenance', () => {
    for (const layout of ['standard', 'compact'] as const) {
        it.each(['inherit', 'text', 'markdown'] as const)('preserves ' + layout + ' %s while global rendering changes', async format => {
            props.layout = layout
            await render()
            const raw = '**Title**\n<script>literal</script>\nnext line'
            await complete({ text: raw }, { ...resolution, outputRenderingFormat: format })
            expect(element.querySelector('.ai-card__text strong') !== null).toBe(format === 'markdown')
            const body = element.querySelector('.ai-card__text')
            await act(async () => { settingsListeners[0]!({ ...projection, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }) })
            expect(element.querySelector('.ai-card__text')).toBe(body)
            expect(element.querySelector('.ai-card__text strong') !== null).toBe(format !== 'text')
            expect(element.querySelector('script')).toBeNull()
            if (format === 'text') expect(body?.textContent).toBe(raw)
            await act(async () => { settingsListeners[0]!({ ...projection, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }) })
            expect(element.querySelector('.ai-card__text strong') !== null).toBe(format === 'markdown')
            expect(callbacks).toHaveLength(1)
            expect(inputs[0]).not.toHaveProperty('outputRenderingFormat')
            expect(cancel).not.toHaveBeenCalled()
        })
    }
    it.each(['streaming', 'completed'] as const)('transfers a synchronous %s result with matching input, body and format before React renders', async status => {
        await render()
        const active = callbacks[0]!
        const source = { ...resolution, outputRenderingFormat: 'markdown' as const, modelId: 'resolved-model' }
        await act(async () => {
            active.onResolved?.(source)
            active.onDelta('first **fragment**')
            if (status === 'completed') active.onCompleted({ text: 'terminal **body**', truncated: true })
            button('Open in side panel').click()
            Reflect.set(source, 'outputRenderingFormat', 'text')
            active.onDelta('late fragment')
        })
        expect(handoff).toHaveBeenCalledTimes(1)
        expect(handoff.mock.calls[0]![0]).toMatchObject({ type: 'workbench.handoff', payload: { text: inputs[0]!.text, modelId: 'resolved-model', result: status === 'completed' ? 'terminal **body**' : 'first **fragment**', outputRenderingFormat: 'markdown', status: status === 'completed' ? 'completed' : 'cancelled', ...(status === 'completed' ? { resultTruncated: true } : {}) } })
        expect(inputs).toHaveLength(1)
    })
    it('copies raw output and retains successful Copy feedback through inherited format updates', async () => {
        const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
        const writeText = vi.fn(async () => undefined)
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
        try {
            await render()
            const raw = '**Title**\n<script>literal</script>'
            await complete({ text: raw })
            await act(async () => { button('Copy').click() })
            expect(writeText).toHaveBeenCalledExactlyOnceWith(raw)
            const copy = button('Copied')
            copy.focus()
            await act(async () => { settingsListeners[0]!({ ...projection, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }) })
            expect(button('Copied')).toBe(copy)
            expect(document.activeElement).toBe(copy)
            expect(callbacks).toHaveLength(1)
            expect(cancel).not.toHaveBeenCalled()
        } finally {
            if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
            else Reflect.deleteProperty(navigator, 'clipboard')
        }
    })
})
