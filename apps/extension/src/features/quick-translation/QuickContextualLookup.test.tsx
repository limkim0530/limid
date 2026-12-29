import type { SettingsProjectionV1, TranslationStartMessageV1, WorkbenchSnapshot } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { deferred, recordingSpeech } from '../../test-utils/speech'
import { createQuickDisplayStore } from './quick-display-store'
import { createQuickNavigationSession } from './quick-navigation-session'
import { QuickTranslationRoot, type QuickTranslationRootProps } from './QuickTranslationRoot'
import { loadContextualLookupUi } from '../contextual-lookup/load-contextual-lookup-ui'
import { mountContextualLookupUi } from '../contextual-lookup/mount-contextual-lookup-ui'
import type { ContextualLookupUiOptions, SourceLookupUiOptions } from '../contextual-lookup/contextual-lookup-ui-api'
import { captureDisplayLookup } from '../contextual-lookup/quick-display-lookup'
import { captureControlSelection } from '../selection/selection-snapshot'
import { createPageContextSource } from '../selection/page-context-source'
import type { PageContextPreparation } from '../selection/page-context-api'

let lookupUiOptions: SourceLookupUiOptions[]
vi.mock('../contextual-lookup/load-contextual-lookup-ui', () => ({ loadContextualLookupUi: vi.fn(async () => ({ mount: (options: ContextualLookupUiOptions) => {
    // These assertions inspect the original-text controls; result selection has its own fixtures.
    if (options.mode === 'quick') lookupUiOptions.push(options)
    const mounted = mountContextualLookupUi(options)
    return { ...mounted, update(next: ContextualLookupUiOptions) { if (next.mode === 'quick') lookupUiOptions.push(next); mounted.update(next) } }
} })) }))

vi.mock('../../platform/chrome/runtime/settings-notifications', () => ({ subscribeSettingsProjection: () => () => undefined }))
const original = 'Prefix\r\nThe bank is open by another bank.'
const settings: SettingsProjectionV1 = { version: 1, revision: 0, actions: [{ id: 'translate', name: 'Translate' }, { id: 'polish', name: 'Polish' }, { id: 'summarize', name: 'Summarize' }, { id: 'analyze', name: 'Analyze' }, { id: 'big-bang', name: 'Big Bang' }, { id: 'make-sentences', name: 'Make Sentences' }, { id: 'page-action', name: 'Page action' }, { id: 'next-action', name: 'Next action' }, { id: 'notify-action', name: 'Notify action' }], hasDefaultProvider: true, defaultProviderId: 'p', defaultModelId: 'm',
    translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' }, pageAction: { id: 'polish', name: 'Polish' },
    speech: { rate: 1, voices: [] }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }
let root: Root, element: HTMLDivElement, props: QuickTranslationRootProps, session: ReturnType<typeof createQuickNavigationSession>
let reads: ReturnType<typeof deferred<SettingsProjectionV1>>[], inputs: TranslationStartMessageV1['payload'][], handlers: TranslationStreamHandlers[]
let recording: ReturnType<typeof recordingSpeech>, locale: 'en' | 'zh-CN', autoRead: boolean
const writeback = { available: () => true, subscribe: () => () => undefined, replace: vi.fn(async () => ({ ok: true as const })), revoke: vi.fn() }, handoff = vi.fn(async (_snapshot: WorkbenchSnapshot) => undefined)
const collectWord = vi.fn<QuickTranslationRootProps['vocabulary']['collect']>()
const clipboard = vi.fn(async (_text: string) => undefined), oldClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const pageControls: HTMLTextAreaElement[] = []

function tree() {
    const task = session.getActivation()
    return <LocaleProvider locale={locale}><QuickTranslationRoot key={task.token} {...props} task={task} selection={task.entry.selection}
        {...(session.getWriteback() ? { writeback: session.getWriteback()! } : {})} /></LocaleProvider>
}
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks(); reads = []; inputs = []; handlers = []; autoRead = false; locale = 'en'
    lookupUiOptions = []
    recording = recordingSpeech()
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    session = createQuickNavigationSession({ selection: { text: original, capturedAt: 1, rect: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 } }, control: true, writeback }, () => root.render(tree()))
    props = { selection: session.getActivation().entry.selection,
        translation: { start: (input, callbacks) => { inputs.push(input); handlers.push(callbacks); return { requestId: String(inputs.length), cancel: vi.fn() } }, dispose: vi.fn() },
        runtime: { getSettingsProjection: () => { const read = deferred<SettingsProjectionV1>(); reads.push(read); return read.promise }, getSitePolicy: vi.fn(), openOptions: vi.fn(), startRegionCapture: vi.fn(), setCardPosition: vi.fn() },
        vocabulary: { lookup: vi.fn(async () => undefined), collect: collectWord, forget: vi.fn() }, workbench: { handoff, settings: vi.fn(), session: vi.fn(), save: vi.fn(), consume: vi.fn() },
        speech: recording.synthesizer, onClose: vi.fn(), display: createQuickDisplayStore() }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
})
afterEach(async () => {
    await act(async () => { session.close(); root.unmount() }); element.remove()
    pageControls.splice(0).forEach(control => control.remove())
    vi.restoreAllMocks()
    if (oldClipboard) Object.defineProperty(navigator, 'clipboard', oldClipboard); else Reflect.deleteProperty(navigator, 'clipboard')
})
const render = async () => { await act(async () => root.render(tree())) }
const resolveRead = async (index = reads.length - 1, value = settings) => { await act(async () => reads[index]!.resolve({ ...value, rendering: { ...value.rendering, readLookupAloud: autoRead } })) }
const complete = async (text = 'Raw **meaning**.') => { await act(async () => { const input = inputs.at(-1)!; handlers.at(-1)!.onResolved?.({ language: { targetLanguage: input.targetLanguage, sourceKind: 'unknown' }, actionId: input.actionId ?? 'translate', providerId: 'p', modelId: 'm', outputRenderingFormat: 'text', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [], ...(input.contextualLookup ? { dictionary: true } : {}) }); handlers.at(-1)!.onCompleted({ text }) }) }
const button = (text: string) => {
    if (text === 'Look up' || text === '查词') return element.querySelector<HTMLButtonElement>('.lookup-submit')!
    const node = [...element.querySelectorAll('button')].find(button => button.textContent === text || button.getAttribute('aria-label') === text || text === 'Retry' && button.getAttribute('aria-label') === 'Translate again')
    if (!node) throw new Error(`Missing ${text}`)
    return node
}
const click = async (text: string) => { await act(async () => button(text).click()) }
async function parent() { await render(); await resolveRead(); await complete('Parent **raw**.') }
async function select(term = 'bank', occurrence: 'first' | 'last' = 'first') {
    await act(async () => {
        const field = element.querySelector('textarea')!
        field.focus()
        const start = occurrence === 'first' ? field.value.indexOf(term) : field.value.lastIndexOf(term)
        field.setSelectionRange(start, start + term.length)
        field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight' }))
    })
}
async function context() { await parent(); await select(); await click('Look up'); await resolveRead(); await complete() }

describe('Quick explicit original-text lookup over controlled DOM and clients', () => {
    it('keeps both texts through a failed script load and retries the controls without replay or focus', async () => {
        vi.mocked(loadContextualLookupUi).mockRejectedValueOnce(new Error('script unavailable'))
        await parent()
        expect(element.querySelector('.ai-card__fallback p')?.textContent).toBe(original)
        expect(element.querySelector('.ai-card__result')?.textContent).toBe('Parent **raw**.')
        button('Copy').focus()
        await click('Lookup controls unavailable: Retry')
        expect(document.activeElement).toBe(button('Copy'))
        expect(element.querySelector('.ai-card__fallback')).toBeNull()
        expect(element.querySelector('textarea')?.value).toContain('The bank')
        expect(inputs).toHaveLength(1)
        expect(reads).toHaveLength(1)
    })

    it('shows the source without stealing focus, maps native display newlines, captures the parent synchronously and sends Translate once', async () => {
        await parent()
        expect(document.activeElement).not.toBe(element.querySelector('textarea'))
        expect(element.querySelector('.ai-card__lookup-actions')?.hasAttribute('hidden')).toBe(true)
        expect(element.querySelector('textarea')?.readOnly).toBe(true)
        expect(element.querySelector('textarea')?.value).toBe(original.replace(/\r\n/g, '\n'))
        await select()
        expect(reads).toHaveLength(1); expect(inputs).toHaveLength(1); expect(recording.requests).toHaveLength(0)
        const old = button('Look up')
        await act(async () => { old.click(); old.click() })
        expect(session.getState().entries).toHaveLength(2)
        expect(session.getState().entries[0]?.result.text).toBe('Parent **raw**.')
        expect(document.activeElement).toBe(element.querySelector('.ai-card__lookup-identity'))
        expect(writeback.revoke).not.toHaveBeenCalled()
        expect(reads).toHaveLength(2)
        await resolveRead()
        expect(inputs[1]).toEqual({ text: original, sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', providerId: 'p', modelId: 'm', contextualLookup: { start: original.indexOf('bank'), end: original.indexOf('bank') + 4 } })
        expect(recording.requests).toHaveLength(0)
        expect(element.querySelector<HTMLButtonElement>('.ai-card__picker')?.dataset.value).toBe('translate')
        expect(element.textContent).not.toContain('Write at cursor')
    })

    it('preserves a candidate through focus to submit and display/locale updates without a new get or translation', async () => {
        await parent(); await select()
        await act(async () => { button('Look up').focus(); locale = 'zh-CN'; props.display!.receive({ ...settings, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, speech: { rate: 1.5, voices: [] } }); root.render(tree()) })
        expect(button('查词').disabled).toBe(false)
        expect(reads).toHaveLength(1); expect(inputs).toHaveLength(1)
        await click('查词'); await resolveRead()
        expect(inputs).toHaveLength(2)
    })

    it.each(['blur', 'outside-button', 'blank', 'submit-leave', 'window-blur', 'hidden'])('clears only the temporary Quick candidate after %s and rejects late events', async (action) => {
        await context(); await select('bank', 'last')
        const field = element.querySelector('textarea')!, query = button('Look up')
        const entries = session.getState().entries
        const hidden = action === 'hidden' ? vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden') : undefined
        await act(async () => {
            if (action === 'blur') field.blur()
            else if (action === 'outside-button') button('Copy').focus()
            else if (action === 'blank') element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
            else if (action === 'submit-leave') { query.focus(); button('Copy').focus() }
            else if (action === 'window-blur') window.dispatchEvent(new Event('blur'))
            else document.dispatchEvent(new Event('visibilitychange'))
        })
        expect(query.disabled).toBe(true)
        expect(element.textContent).not.toContain('Selected:')
        await act(async () => {
            query.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            field.dispatchEvent(new Event('select', { bubbles: true }))
            field.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
            field.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
        })
        expect(reads).toHaveLength(2); expect(inputs).toHaveLength(2); expect(recording.requests).toHaveLength(0)
        expect(session.getState().entries).toEqual(entries)
        expect(element.querySelector('.ai-card__lookup-identity')?.textContent).toContain('Lookup: bank')
        expect(element.querySelector('.ai-card__result')?.textContent).toContain('Raw **meaning**.')
        hidden?.mockReturnValue('visible')
        await act(async () => { field.focus(); field.dispatchEvent(new Event('select', { bubbles: true })); field.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true })) })
        expect(query.disabled).toBe(true)
        await select(); await click('Look up'); expect(reads).toHaveLength(3)
        hidden?.mockRestore()
    })

    it('rechecks actual offsets before the first await and clears a changed candidate', async () => {
        await parent(); await select()
        await act(async () => { const field = element.querySelector('textarea')!; field.setSelectionRange(field.value.lastIndexOf('bank'), field.value.lastIndexOf('bank') + 4); button('Look up').click() })
        expect(reads).toHaveLength(1); expect(session.getState().entries).toHaveLength(1)
        expect(button('Look up').disabled).toBe(true)
        await select('bank', 'last'); await click('Look up'); await resolveRead()
        expect(inputs[1]?.contextualLookup?.start).toBe(original.lastIndexOf('bank'))
    })

    it('rejects whole/blank/punctuation/multiline choices and does not recreate a candidate on compositionend', async () => {
        await parent()
        for (const [start, end] of [[0, original.length - 1], [0, 0], [10, 11], [5, 9], [original.length - 2, original.length - 1]]) {
            await act(async () => { const field = element.querySelector('textarea')!; field.setSelectionRange(start!, end!); field.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true })) })
            expect(button('Look up').disabled).toBe(true)
        }
        await select()
        await act(async () => element.querySelector('textarea')!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
        expect(button('Look up').disabled).toBe(true)
        expect(button('Translate again').disabled).toBe(true)
        await act(async () => element.querySelector('textarea')!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
        expect(button('Look up').disabled).toBe(true)
        expect(reads).toHaveLength(1)
        await select(); expect(button('Look up').disabled).toBe(false)
    })

    it('same-range double clicks are a single explicit attempt, keep range and preserve forward', async () => {
        await context()
        await select('bank', 'last'); await click('Look up'); await resolveRead(); await complete('Second occurrence')
        await act(async () => session.navigate(-1))
        expect(inputs).toHaveLength(3)
        await select(); const retry = button('Look up')
        await act(async () => { retry.click(); retry.click() })
        expect(reads).toHaveLength(4)
        expect(session.getState().entries).toHaveLength(3)
        expect(session.canNavigate(1)).toBe(true)
        await resolveRead(); expect(inputs).toHaveLength(4)
        expect(inputs.at(-1)?.contextualLookup).toEqual(inputs[1]?.contextualLookup)
    })

    it.each(['success', 'failure'] as const)('Back during a get ignores late %s and restoration never starts it again', async outcome => {
        await parent(); await select(); await click('Look up')
        expect(button('Open in side panel').disabled).toBe(true)
        await act(async () => session.navigate(-1))
        if (outcome === 'success') await resolveRead(); else await act(async () => reads[1]!.reject(new Error('old failure')))
        expect(element.querySelector('.ai-card__result')?.textContent).toBe('Parent **raw**.')
        await act(async () => session.navigate(1))
        expect(element.textContent).toContain('Lookup: bank')
        expect(reads).toHaveLength(2); expect(inputs).toHaveLength(1); expect(recording.requests).toHaveLength(0)
        await click('Retry'); await resolveRead(); expect(inputs).toHaveLength(2)
    })

    it('copies the active term without speech, clears candidates and allows retry after rejection', async () => {
        props.speech = recordingSpeech(false).synthesizer
        await context(); await select('another')
        const term = button('Copy selected text')
        expect(term.closest('.ai-card__lookup-identity')).not.toBeNull()
        expect(button('Translate full text').closest('.ai-card__original-tools')).not.toBeNull()
        clipboard.mockRejectedValueOnce(new Error('denied'))
        await click('Copy selected text')
        expect(button('Look up').disabled).toBe(true)
        expect(element.textContent).toContain('Copy was unavailable')
        await click('Copy selected text')
        expect(element.textContent).not.toContain('Copy was unavailable')
        expect(button('Selected text copied')).toBe(term)
        expect(button('Copy original').title).toBe('Copy original')
        expect(button('Copy').title).toBe('Copy translation')
        expect(clipboard.mock.calls).toEqual([['bank'], ['bank']])
        expect(inputs).toHaveLength(2)
        expect(session.getState().entries).toHaveLength(2)
    })

    it('keeps term feedback across result updates and ignores late writes after another copy or term', async () => {
        await parent(); await select(); await click('Look up'); await resolveRead()
        expect(button('Translate full text').disabled).toBe(true)
        await click('Copy selected text')
        await complete()
        expect(button('Selected text copied').title).toBe('Copy selected text')
        const pending = deferred<undefined>(), old = deferred<undefined>()
        clipboard.mockImplementationOnce(() => pending.promise)
        await click('Selected text copied'); await click('Copy original')
        await act(async () => pending.reject(new Error('late')))
        expect(button('Original copied').title).toBe('Copy original')
        expect(element.textContent).not.toContain('Copy was unavailable')
        clipboard.mockImplementationOnce(() => old.promise)
        await click('Copy selected text')
        await select('another'); await click('Look up'); await resolveRead(); await complete()
        await click('Copy')
        await act(async () => old.resolve(undefined))
        expect(button('Copied').title).toBe('Copy translation')
        await click('Copy selected text')
        expect(clipboard).toHaveBeenLastCalledWith('another')
        expect(button('Copy').title).toBe('Copy translation')
    })

    it('Full Translate is a fresh ordinary branch, while Back restores each original raw result without requests', async () => {
        await context()
        expect(element.querySelector('textarea')?.value).toContain('The bank')
        expect(element.textContent).toContain('Lookup: bank')
        await click('Translate full text')
        expect(session.getState().entries).toHaveLength(3)
        await resolveRead(); expect(inputs[2]?.actionId).toBe('translate'); expect(inputs[2]?.contextualLookup).toBeUndefined()
        await complete('Full text raw')
        await act(async () => session.navigate(-1))
        expect(element.querySelector('.ai-card__result')?.textContent).toBe('Raw **meaning**.')
        await act(async () => session.navigate(-1))
        expect(element.querySelector('.ai-card__result')?.textContent).toBe('Parent **raw**.')
        expect(element.querySelector<HTMLButtonElement>('.ai-card__picker')?.dataset.value).toBe('polish')
        expect(button('Write at cursor').disabled).toBe(false)
        expect(inputs).toHaveLength(3); expect(writeback.revoke).not.toHaveBeenCalled()
    })

    it('opens a selected word on its own, without the sentence, and Back returns to the parent without a request', async () => {
        await parent(); await select()
        const open = button('Translate selected text')
        await act(async () => { open.click(); open.click() }); await resolveRead()
        expect(inputs).toHaveLength(2)
        expect(inputs[1]).toEqual({ text: 'bank', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', providerId: 'p', modelId: 'm', wordLookup: 'details' })
        await complete('Word: bank'); await act(async () => { session.navigate(-1) })
        expect(element.querySelector('.ai-card__result')?.textContent).toBe('Parent **raw**.')
        await act(async () => { session.navigate(1) }); expect(inputs).toHaveLength(2); expect(session.getState().entries).toHaveLength(2)
    })
    it('opens another word from a contextual result, names the language of the sentence and keeps the automatic pair', async () => {
        const automatic = { ...settings, translation: { ...settings.translation, sourceLanguage: 'auto', targetLanguage: 'auto' } }
        await render(); await resolveRead(0, automatic); await complete(); await select(); await click('Look up'); await resolveRead(1, automatic)
        await act(async () => {
            handlers.at(-1)!.onResolved?.({ language: { sourceLanguage: 'fr', targetLanguage: 'zh-Hans', sourceKind: 'detected' }, actionId: 'translate', providerId: 'p2', modelId: 'm2', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [], dictionary: true, outputRenderingFormat: 'text' })
            handlers.at(-1)!.onCompleted({ text: 'Meaning' })
        })
        await select('open'); await click('Translate selected text'); await resolveRead(2, automatic)
        expect(inputs[2]).toEqual({ text: 'open', sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' }, lookupSourceLanguage: 'fr', actionId: 'translate', providerId: 'p2', modelId: 'm2', wordLookup: 'details' })
    })
    it('translates a selected phrase on its own as ordinary text in the language chosen on the card', async () => {
        await parent(); await act(async () => { session.getActivation().chooseTarget('de', settings.translation.autoTargets) }); await resolveRead(); await complete('Parent in German.')
        await select('bank is open'); const open = button('Translate selected text'); expect(open.disabled).toBe(false)
        await act(async () => { open.click(); open.click() }); await resolveRead()
        expect(inputs).toHaveLength(3)
        expect(inputs[2]).toEqual({ text: 'bank is open', sourceLanguage: 'en', targetLanguage: 'de', actionId: 'translate', providerId: 'p', modelId: 'm' })
        await complete('Phrase'); await act(async () => { session.navigate(-1) })
        expect(element.querySelector('.ai-card__result')?.textContent).toBe('Parent in German.')
        await act(async () => { session.navigate(1) }); expect(inputs).toHaveLength(3); expect(session.getState().entries).toHaveLength(3)
    })
    it('translates a selected word as ordinary text while the card knows no model yet', async () => {
        await render(); await resolveRead(0, { ...settings, hasDefaultProvider: false }); await select()
        await click('Translate selected text'); await resolveRead(1)
        expect(inputs).toEqual([{ text: 'bank', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', providerId: 'p', modelId: 'm' }])
    })
    it('looks up a word in a task opened from a result, with the languages of that task', async () => {
        await parent()
        const derived = { text: 'Careful readers learn careful words', sourceLanguage: 'auto', targetLanguage: 'auto', actionId: 'translate', providerId: 'p', modelId: 'm' }
        const automatic = { ...derived, autoTargets: settings.translation.autoTargets }
        await act(async () => { session.getActivation().chooseResultSelection(derived, { text: 'Parent **raw**.', input: inputs[0]! }) })
        await resolveRead(); expect(inputs[1]).toEqual(automatic); await complete('Selected')
        await select('learn'); await click('Look up'); await resolveRead()
        expect(inputs[2]).toEqual({ ...automatic, contextualLookup: { start: 16, end: 21 } }); await complete()
        await act(async () => { session.getActivation().chooseTarget('de', settings.translation.autoTargets) }); await resolveRead()
        expect(inputs[3]).toMatchObject({ text: derived.text, targetLanguage: 'de', contextualLookup: { start: 16, end: 21 } })
    })
    it('translates a phrase in a task opened from a result with the languages of that task, also after a lookup in it', async () => {
        await parent()
        const derived = { text: 'Careful readers learn careful words', sourceLanguage: 'auto', targetLanguage: 'auto', actionId: 'translate', providerId: 'p', modelId: 'm' }
        await act(async () => { session.getActivation().chooseResultSelection(derived, { text: 'Parent **raw**.', input: inputs[0]! }) })
        await resolveRead(); await complete('Selected'); await select('learn'); await click('Look up'); await resolveRead(); await complete()
        await select('Careful readers'); await click('Translate selected text'); await resolveRead()
        expect(inputs[3]).toEqual({ ...derived, autoTargets: settings.translation.autoTargets, text: 'Careful readers' })
    })

    it('collects the actual completed input word and copies raw output even after choosing another candidate', async () => {
        await context(); await select('another')
        await click('Copy')
        expect(clipboard).toHaveBeenCalledExactlyOnceWith('Raw **meaning**.')
        await click('Save word')
        expect(collectWord).toHaveBeenCalledExactlyOnceWith({ term: 'bank', description: 'Raw **meaning**.', sourceLanguage: 'en', targetLanguage: 'ja' })
    })

    it('sends safe preflight-failed context snapshots with range but blocks transfer while context is preparing', async () => {
        await parent(); await select(); autoRead = true; await click('Look up')
        const transfer = button('Open in side panel')
        await act(async () => transfer.click()); expect(handoff).not.toHaveBeenCalled()
        await resolveRead(1, { ...settings, hasDefaultProvider: false })
        await click('Open in side panel')
        expect(handoff).toHaveBeenCalledExactlyOnceWith({ text: original, sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', contextualLookup: { start: original.indexOf('bank'), end: original.indexOf('bank') + 4 }, result: '', outputRenderingFormat: 'inherit', status: 'failed' })
        expect(recording.requests).toHaveLength(0)
    })

    it('a changed textarea value or runtime clears the candidate instead of issuing an old lookup', async () => {
        await parent(); await select()
        await act(async () => { element.querySelector('textarea')!.value = 'Changed display'; button('Look up').click() })
        expect(reads).toHaveLength(1); expect(session.getState().entries).toHaveLength(1)
        await select()
        props.runtime = { ...props.runtime }
        await render()
        expect(button('Look up').disabled).toBe(true)
        await resolveRead(); await complete('New client parent')
        expect(inputs).toHaveLength(2); expect(session.getState().entries).toHaveLength(1)
    })

    it('a streaming handoff freezes the actual input/range and latest raw fragment as cancelled', async () => {
        await parent(); await select(); await click('Look up'); await resolveRead()
        await act(async () => handlers.at(-1)!.onDelta('Latest **fragment**'))
        await click('Open in side panel')
        expect(handoff).toHaveBeenCalledExactlyOnceWith({ text: original, sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'p', modelId: 'm', actionId: 'translate', contextualLookup: inputs[1]?.contextualLookup, result: 'Latest **fragment**', outputRenderingFormat: 'inherit', status: 'cancelled' })
        expect(inputs).toHaveLength(2)
    })

    it('uses the latest synchronous card read intent once per accepted attempt and never on Back/Forward', async () => {
        await parent(); await select()
        await act(async () => { autoRead = true; button('Look up').click() })
        expect(autoRead).toBe(true); expect(recording.requests).toHaveLength(0)
        await resolveRead()
        expect(recording.requests.map(item => item.request.text)).toEqual(['bank'])
        await complete()
        await click('Stop reading selected word')
        expect(recording.requests[0]?.signal.aborted).toBe(true)
        await click('Read selected word')
        expect(recording.requests.at(-1)?.request.text).toBe('bank')
        await act(async () => session.navigate(-1))
        expect(recording.requests.at(-1)?.signal.aborted).toBe(true)
        await act(async () => session.navigate(1))
        expect(recording.requests).toHaveLength(2)
        expect(element.querySelector('input[type=checkbox]')).toBeNull()
        await click('Retry'); await resolveRead(); expect(recording.requests).toHaveLength(3)
    })

    it('auto-read failure keeps the Provider request, and unchecking only affects the next attempt', async () => {
        await parent(); await select(); autoRead = true
        await click('Look up'); await resolveRead()
        await act(async () => recording.requests[0]!.pending.reject(new Error('controlled sound failure')))
        expect(inputs).toHaveLength(2)
        expect(element.textContent).toContain('Could not read this text aloud.')
        await complete()
        await click('Read selected word')
        const reading = recording.requests.at(-1)!
        autoRead = false
        expect(reading.signal.aborted).toBe(false)
        await click('Retry'); await resolveRead()
        expect(reading.signal.aborted).toBe(true)
        expect(recording.requests).toHaveLength(2)
    })

    it('hides voice controls when unavailable and clears the selection without closing the original', async () => {
        props.speech = recordingSpeech(false).synthesizer
        await parent(); await select()
        expect(element.querySelector('.ai-card__lookup-actions .selection-preview')?.textContent).toBe('bank')
        await click('Cancel selection')
        expect(document.activeElement).toBe(element.querySelector('textarea'))
        expect(element.querySelector('.ai-card__speak-source')).toBeNull()
        expect(element.querySelector('input[type=checkbox]')).toBeNull()
        expect(button('Look up').closest('[hidden]')).not.toBeNull()
        expect(reads).toHaveLength(1)
    })
})

describe('Quick captured automatic submission through the real Root', () => {
    const enable = async (enabled = true) => { await act(async () => props.display!.receive({ ...settings, rendering: { ...settings.rendering, lookupAutomatically: enabled } })) }
    it('rechecks configuration and mode in the captured callback before a settings read', async () => {
        await parent(); await enable(); await select()
        const field = element.querySelector('textarea')!, captured = captureDisplayLookup(field, lookupUiOptions.at(-1)!)!
        expect(captured.current()).toBe(true)
        await act(async () => props.display!.receive({ ...settings, revision: 1, rendering: { ...settings.rendering, lookupAutomatically: true } }))
        expect(captured.current()).toBe(false); expect(captured.submit()).toBe(false); expect(reads).toHaveLength(1)
        await select(); const next = captureDisplayLookup(field, lookupUiOptions.at(-1)!)!
        await enable(false); expect(next.current()).toBe(false); expect(next.submit()).toBe(false); expect(inputs).toHaveLength(1)
    })
    it('accepts a captured CRLF range once, rejects the retired callback and never auto Retries current context', async () => {
        await parent(); await enable(); await select()
        const captured = captureDisplayLookup(element.querySelector('textarea')!, lookupUiOptions.at(-1)!)!
        await act(async () => { expect(captured.submit()).toBe(true); expect(captured.submit()).toBe(false) })
        expect(reads).toHaveLength(2); await resolveRead(); await complete()
        expect(inputs[1]?.contextualLookup).toEqual({ start: original.indexOf('bank'), end: original.indexOf('bank') + 4 })
        expect(inputs[1]?.text).toBe(original)
        await select(); expect(captureDisplayLookup(element.querySelector('textarea')!, lookupUiOptions.at(-1)!)).toBeUndefined()
        expect(inputs).toHaveLength(2)
    })
})

describe('Quick page confirmation captures the real Root lifetime and current input', () => {
    async function pageParent() {
        const control = document.createElement('textarea'); control.value = 'The bank and bank.'; control.setSelectionRange(13, 17)
        document.body.append(control); pageControls.push(control)
        const snapshot = captureControlSelection(control, { ownHostTagNames: [], pointer: { x: 1, y: 1 } })!
        const pageContext = createPageContextSource(snapshot, { ownHostTagNames: [], isAllowed: () => true })!
        session = createQuickNavigationSession({ selection: snapshot, control: true, writeback, pageContext }, () => root.render(tree()))
        await parent()
        const options = lookupUiOptions.at(-1)!
        if (options.mode !== 'quick' || !options.view.pageContext) throw new Error('Missing current page source')
        return { control, api: options.view.pageContext }
    }
    const preparation = (result: ReturnType<NonNullable<Extract<ContextualLookupUiOptions, { mode: 'quick' }>['view']['pageContext']>['prepare']>): PageContextPreparation => {
        expect(typeof result).toBe('object'); return result as PageContextPreparation
    }
    it('keeps the page command available beside a disabled archived action without reading context on disclosure or synthetic click', async () => {
        const { control } = await pageParent()
        const read = vi.spyOn(control, 'value', 'get')
        await act(async () => props.display!.receive({ ...settings, actions: [] }))
        const picker = element.querySelector<HTMLButtonElement>('.ai-card__picker')!
        expect(picker.disabled).toBe(false)
        await act(async () => picker.click())
        const archived = element.querySelector<HTMLButtonElement>('.ai-card__menu [aria-current=true]')!
        expect(archived.disabled).toBe(true)
        expect(archived.textContent).toBe('Polish')
        expect(button('Look up with page context').disabled).toBe(false)
        await click('Look up with page context')
        expect(read).not.toHaveBeenCalled()
        expect(inputs).toHaveLength(1)
        expect(session.getState().entries).toHaveLength(1)
    })

    it('view makes no request or writeback change; one confirm archives Polish and starts exactly one approved Translate', async () => {
        const { api } = await pageParent(), ready = preparation(api.prepare())
        expect(reads).toHaveLength(1); expect(inputs).toHaveLength(1); expect(writeback.revoke).not.toHaveBeenCalled(); expect(recording.requests).toHaveLength(0)
        expect(session.getState().entries).toHaveLength(1)
        await act(async () => { expect(ready.confirm()).toEqual({ text: 'The bank and bank.', contextualLookup: { start: 13, end: 17 } }); expect(ready.confirm()).toBe('changed') })
        expect(reads).toHaveLength(2); expect(session.getState().entries[0]?.result.input?.actionId).toBe('polish')
        expect(session.getState().entries[0]?.result.text).toBe('Parent **raw**.'); expect(writeback.revoke).not.toHaveBeenCalled()
        await resolveRead(); expect(inputs[1]?.actionId).toBe('translate'); expect(inputs[1]?.text).toBe('The bank and bank.')
        expect(inputs[1]?.contextualLookup).toEqual({ start: 13, end: 17 }); expect(recording.requests).toHaveLength(0)
        await complete(); await act(async () => session.navigate(-1))
        expect(reads).toHaveLength(2); expect(element.querySelector<HTMLButtonElement>('.ai-card__picker')?.dataset.value).toBe('polish'); expect(button('Write at cursor').disabled).toBe(false)
    })
    it('a settings revision consumes the old owner before confirmation with no branch or settings read', async () => {
        const { api } = await pageParent(), ready = preparation(api.prepare())
        await act(async () => props.display!.receive({ ...settings, revision: 1 }))
        expect(ready.current()).toBe(false); expect(ready.confirm()).toBe('changed')
        expect(reads).toHaveLength(1); expect(inputs).toHaveLength(1); expect(session.getState().entries).toHaveLength(1)
    })
    it('ordinary Retry cancels the old intent, preserves the original source slot and refuses a busy view without reading the control', async () => {
        const { api, control } = await pageParent(), ready = preparation(api.prepare())
        const values = vi.spyOn(control, 'value', 'get')
        await click('Retry'); expect(api.prepare()).toBe('changed'); expect(ready.confirm()).toBe('changed')
        expect(values).not.toHaveBeenCalled(); expect(reads).toHaveLength(2)
        await resolveRead(); await complete()
        const options = lookupUiOptions.at(-1)!
        if (options.mode !== 'quick' || !options.view.pageContext) throw new Error('Retry must retain the actual source slot')
        expect(preparation(options.view.pageContext.prepare()).text).toBe('The bank and bank.')
    })
    it('a retired callback cannot read a new source or start an extra request', async () => {
        const { api, control } = await pageParent(), ready = preparation(api.prepare()), values = vi.spyOn(control, 'value', 'get')
        await act(async () => session.openSource({ selection: { ...props.selection, text: 'new' } }))
        expect(ready.confirm()).toBe('changed'); expect(values).not.toHaveBeenCalled()
        expect(reads).toHaveLength(2); expect(inputs).toHaveLength(1); expect(session.getState().entries).toHaveLength(2)
    })
})
