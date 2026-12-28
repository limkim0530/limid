import type { TranslationResolution, WorkbenchSnapshot } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { useTranslation } from '../translation/use-translation'
import { fromWorkbenchSnapshot, workbenchForm } from './snapshot'
import { useWorkbenchSession } from './use-workbench-session'
import { resultSelectionInput } from '../translation/result-selection-input'

const empty: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text: '', sourceLanguage: 'auto', targetLanguage: 'ja', providerId: 'p', modelId: 'm', actionId: 'translate', result: '', status: 'idle' }
const resolution: TranslationResolution = { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, outputRenderingFormat: 'inherit' as const, providerId: 'p', modelId: 'm', actionId: 'translate', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] }
let root: Root
let element: HTMLDivElement
let session: ReturnType<typeof useWorkbenchSession>
let run: ReturnType<typeof useTranslation>
let handlers: TranslationStreamHandlers[]
let saved: WorkbenchSnapshot[]
let saveGate: Promise<unknown> | undefined
let keepResultOnEdit = false
const cancelled = vi.fn()
const changed = vi.fn()
const saveFailed = vi.fn()

beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    handlers = []
    saved = []
    saveGate = undefined
    keepResultOnEdit = false
    const client = createWorkbenchClient(async (request) => {
        if (request.type === 'workbench.session.save') { saved.push(request.payload); if (saveGate) return saveGate }
        return { version: 1, type: 'workbench.session', payload: { schemaVersion: 2 } }
    })
    const translation = { start: (_input: unknown, callbacks: TranslationStreamHandlers) => { handlers.push(callbacks); return { requestId: String(handlers.length), cancel: cancelled } }, dispose: vi.fn() }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    function Harness() {
        run = useTranslation(translation)
        session = useWorkbenchSession({ client, run, initialForm: empty, keepCompletedResultOnEdit: keepResultOnEdit, onTaskChange: changed, onSaveFailure: saveFailed })
        return <span>{session.form.text} / {run.state.text}</span>
    }
    await act(async () => { root.render(<Harness />) })
    await act(async () => { session.initialize(1, fromWorkbenchSnapshot(empty)) })
    changed.mockClear()
})
afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
    vi.useRealTimers()
})

async function complete(text: string, output: string): Promise<void> {
    await act(async () => { session.edit({ text }); session.start() })
    await act(async () => { handlers.at(-1)!.onResolved?.(resolution); handlers.at(-1)!.onCompleted({ text: output, historyId: text, usage: { outputTokens: 3 } }) })
}

describe('workbench task coordination', () => {
    it('atomically accepts selected result text and restores the parent result with its unrun form and snapshot semantics', async () => {
        keepResultOnEdit = true
        await act(async () => { session.initialize(1, fromWorkbenchSnapshot({ ...empty, text: 'Parent source', result: 'A completed English phrase.', status: 'completed' })) })
        await act(async () => { session.edit({ text: 'Unrun parent draft', modelId: 'draft-model', targetLanguage: 'fr' }) })
        const parent = run.getState(), draft = session.getForm()
        expect(parent.status).toBe('completed'); expect(session.hasUnrunDraft).toBe(true)
        const candidate = resultSelectionInput('English phrase', parent, { autoTargets: { first: 'zh-Hans', second: 'en' } })
        await act(async () => {
            expect(session.resultSelection(candidate, parent.input, parent.text)).toBe(true)
            expect(session.resultSelection(candidate, parent.input, parent.text)).toBe(false)
        })
        expect(handlers).toHaveLength(1); expect(session.form).toEqual(candidate)
        expect(run.state.input).not.toHaveProperty('wordLookup'); expect(run.state.input).not.toHaveProperty('contextualLookup')
        await act(async () => { handlers[0]!.onCompleted({ text: '中文词组' }); session.navigate(-1) })
        expect(session.form).toEqual(draft); expect(run.state.text).toBe(parent.text); expect(session.hasUnrunDraft).toBe(true)
        await act(async () => { vi.advanceTimersByTime(250) })
        expect(saved.at(-1)).toMatchObject({ text: draft.text, modelId: 'draft-model', result: '', status: 'idle' })
        await act(async () => { session.navigate(1) })
        expect(run.state).toMatchObject({ status: 'completed', text: '中文词组', input: candidate }); expect(session.hasUnrunDraft).toBe(false)
        expect(handlers).toHaveLength(1)
    })
    it('rejects stale result proof, malformed selection and paused acceptance without changing the form', async () => {
        await complete('Parent', 'An English phrase')
        const state = run.getState(), form = session.getForm(), candidate = resultSelectionInput('English phrase', state, { autoTargets: { first: 'zh-Hans', second: 'en' } })
        await act(async () => {
            expect(session.resultSelection(candidate, { ...state.input! }, state.text)).toBe(false)
            expect(session.resultSelection(candidate, state.input, 'stale')).toBe(false)
            expect(session.resultSelection({ ...candidate, contextualLookup: { start: 0, end: 4 } }, state.input, state.text)).toBe(false)
            session.pauseSaving(); expect(session.resultSelection(candidate, state.input, state.text)).toBe(false)
        })
        expect(session.getForm()).toEqual(form); expect(run.getState()).toEqual(state); expect(handlers).toHaveLength(1)
    })
    it('returns from a running ordinary child with its latest delta and rejects late child completion', async () => {
        await complete('Parent', 'An English phrase')
        const parent = run.getState(), candidate = resultSelectionInput('English phrase', parent, { autoTargets: { first: 'zh-Hans', second: 'en' } })
        await act(async () => { session.resultSelection(candidate, parent.input, parent.text) })
        const child = handlers[1]!
        await act(async () => { child.onDelta('latest partial'); session.navigate(-1); child.onCompleted({ text: 'late wrong child' }) })
        expect(run.state.text).toBe(parent.text); expect(cancelled).toHaveBeenCalledOnce()
        await act(async () => { session.navigate(1) })
        expect(run.state).toMatchObject({ status: 'cancelled', text: 'latest partial', input: candidate }); expect(handlers).toHaveLength(2)
    })
    it.each(['completed', 'cancelled', 'failed'] as const)('applies defaults once to a %s result, saves only the new draft and restores the old task', async status => {
        const original = { ...empty, text: 'The bank is open.', sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' }, contextualLookup: { start: 4, end: 8 } } as const
        await act(async () => {
            session.initialize(1, fromWorkbenchSnapshot({ ...original, result: 'Old explanation', status, outputRenderingFormat: 'markdown', language: resolution.language }))
        })
        const before = structuredClone(run.getState()), token = session.getToken()
        saved.length = 0
        changed.mockClear()
        await act(async () => {
            expect(session.applyDefaults({ ...session.getForm(), sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'new', modelId: 'new-model' })).toBe(true)
            expect(session.applyDefaults(session.getForm())).toBe(false)
        })
        expect(session.getToken()).toBe(token + 1)
        expect(changed).toHaveBeenCalledTimes(1)
        expect(run.getState()).toEqual(before)
        expect(session.hasUnrunDraft).toBe(true)
        expect(session.getForm()).toMatchObject({ text: original.text, contextualLookup: original.contextualLookup, actionId: 'translate', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'new', modelId: 'new-model' })
        expect(session.getForm().autoTargets).toBeUndefined()
        await act(async () => vi.advanceTimersByTimeAsync(249))
        expect(saved).toHaveLength(0)
        await act(async () => vi.advanceTimersByTimeAsync(1))
        expect(saved).toEqual([{ ...session.getForm(), result: '', outputRenderingFormat: 'inherit', status: 'idle' }])
        await act(async () => session.pauseSaving())
        await act(async () => session.resumeSaving())
        expect(saved.at(-1)).toEqual({ ...session.getForm(), result: '', outputRenderingFormat: 'inherit', status: 'idle' })
        await act(async () => session.applyDefaults({ ...session.getForm(), targetLanguage: 'fr' }))
        expect(session.hasUnrunDraft).toBe(true)
        await act(async () => session.navigate(-1))
        expect(session.getForm()).toEqual(workbenchForm(original))
        expect(run.getState()).toEqual(before)
        expect(session.canBack).toBe(false)
        await act(async () => session.navigate(1))
        expect(session.getForm().targetLanguage).toBe('fr')
        expect(run.getState()).toEqual(before)
        expect(saved.at(-1)?.status).toBe('idle')
        expect(handlers).toHaveLength(0)
        expect(cancelled).not.toHaveBeenCalled()
        await act(async () => { expect(session.start()).toBe(true); handlers[0]!.onCompleted({ text: 'New explanation' }) })
        expect(session.hasUnrunDraft).toBe(false)
        await act(async () => vi.advanceTimersByTimeAsync(250))
        expect(saved.at(-1)).toMatchObject({ targetLanguage: 'fr', result: 'New explanation', status: 'completed' })
    })

    it('keeps the explicit unrun marker when defaults return to the old input and pagehide saves a partial-result draft', async () => {
        await act(async () => session.initialize(1, fromWorkbenchSnapshot({ ...empty, text: 'Original', result: 'Fragment', status: 'failed' })))
        const original = session.getForm()
        await act(async () => { session.applyDefaults({ ...original, targetLanguage: 'fr' }); session.applyDefaults(original); window.dispatchEvent(new Event('pagehide')) })
        expect(saved.at(-1)).toEqual({ ...original, result: '', status: 'idle', outputRenderingFormat: 'inherit' })
        expect(session.hasUnrunDraft).toBe(true)
        expect(run.getState().text).toBe('Fragment')
    })

    it('applies an idle draft without a branch and rejects active/paused or invalid detail applications synchronously', async () => {
        await act(async () => session.edit({ text: 'Original' }))
        await act(async () => {
            expect(session.applyDefaults({ ...session.getForm(), targetLanguage: 'fr' })).toBe(true)
            expect(session.canApplyDefaults()).toBe(true)
            session.pauseSaving()
            expect(session.canApplyDefaults()).toBe(false)
            expect(session.applyDefaults({ ...session.getForm(), targetLanguage: 'de' })).toBe(false)
            session.resumeSaving()
            expect(session.applyDefaults({ ...session.getForm(), wordLookup: 'details', providerId: undefined, modelId: undefined })).toBe(false)
            session.start()
            expect(session.canApplyDefaults()).toBe(false)
            expect(session.applyDefaults({ ...session.getForm(), targetLanguage: 'de' })).toBe(false)
        })
        expect(session.canBack).toBe(false)
        expect(session.getForm().targetLanguage).toBe('fr')
        expect(handlers).toHaveLength(1)
    })

    it('keeps a visible applied draft when its save fails', async () => {
        await complete('Original', 'Readable result')
        saveGate = Promise.reject(new Error('Storage unavailable'))
        void saveGate.catch(() => undefined)
        await act(async () => { session.applyDefaults({ ...session.getForm(), targetLanguage: 'fr' }) })
        await act(async () => vi.advanceTimersByTimeAsync(250))
        expect(saveFailed).toHaveBeenCalledTimes(1)
        expect(session.getForm().targetLanguage).toBe('fr')
        expect(run.getState().text).toBe('Readable result')
        expect(session.hasUnrunDraft).toBe(true)
    })
    it.each([
        { text: '' }, { text: 'word\nWORD' }, { text: Array.from({ length: 11 }, (_, i) => `word${i}`).join('\n') },
        { text: 'x'.repeat(101) }, { providerId: '' }, { modelId: '' }, { targetLanguage: 'auto' },
        { actionId: 'translate' }, { contextualLookup: { start: 0, end: 4 } },
    ])('rejects a bad writing candidate before any task or navigation mutation: %j', async (patch) => {
        await act(async () => { session.edit({ text: 'original idle draft' }) })
        changed.mockClear()
        const form = { ...session.getForm() }, token = session.getToken(), state = { ...run.getState() }
        await act(async () => expect(session.generate({ ...empty, actionId: 'big-bang', text: 'word', ...patch })).toBe(false))
        expect(session.getForm()).toEqual(form)
        expect(session.getToken()).toBe(token)
        expect(run.getState()).toEqual(state)
        expect(session.canBack).toBe(false)
        expect(handlers).toHaveLength(0)
        expect(changed).not.toHaveBeenCalled()
    })
    it('accepts once, archives an idle original, clears context, stops and restores both tasks without a request', async () => {
        const original = 'The bank is beside a river.'
        await act(async () => session.edit({ text: original }))
        const writing = { ...empty, text: 'bank\nice cream', sourceLanguage: 'en', actionId: 'make-sentences' }
        await act(async () => { expect(session.generate(writing)).toBe(true); expect(session.generate(writing)).toBe(false) })
        expect(handlers).toHaveLength(1)
        expect(session.getForm()).toEqual({ text: writing.text, sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'p', modelId: 'm', actionId: 'make-sentences' })
        await act(async () => { handlers[0]!.onResolved?.({ ...resolution, actionId: 'make-sentences', outputRenderingFormat: 'text' }); handlers[0]!.onDelta('One sentence.'); run.cancel() })
        await act(async () => session.navigate(-1))
        expect(session.getForm().text).toBe(original)
        expect(run.getState()).toMatchObject({ status: 'idle', text: '' })
        await act(async () => { handlers[0]!.onDelta('late'); handlers[0]!.onCompleted({ text: 'late wrong output' }); session.navigate(1) })
        expect(run.getState()).toMatchObject({ status: 'cancelled', text: 'One sentence.', outputRenderingFormat: 'text' })
        expect(handlers).toHaveLength(1)
        await act(async () => { expect(session.generate(writing)).toBe(true); handlers[1]!.onCompleted({ text: 'Explicit retry result' }) })
        await act(async () => session.navigate(-1))
        expect(session.getForm().text).toBe(original)
        expect(session.canBack).toBe(false)
        await act(async () => session.navigate(1))
        expect(run.getState().text).toBe('Explicit retry result')
        expect(handlers).toHaveLength(2)
    })
    it('does not create an empty initial back target and saves the complete current writing snapshot', async () => {
        await act(async () => { expect(session.generate({ ...empty, text: 'word', sourceLanguage: 'en', actionId: 'big-bang' })).toBe(true) })
        expect(session.canBack).toBe(false)
        await act(async () => { handlers[0]!.onResolved?.({ ...resolution, actionId: 'big-bang', outputRenderingFormat: 'markdown' }); handlers[0]!.onCompleted({ text: 'Story.', truncated: true }) })
        await act(async () => vi.advanceTimersByTime(250))
        expect(saved.at(-1)).toEqual({ text: 'word', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'p', modelId: 'm', actionId: 'big-bang', result: 'Story.', outputRenderingFormat: 'markdown', status: 'completed', resultTruncated: true, language: resolution.language })
    })
    it('rejects while paused or busy and preserves a completed contextual original in its own branch', async () => {
        const writing = { ...empty, actionId: 'big-bang', text: 'bank' }
        await act(async () => { session.pauseSaving(); expect(session.generate(writing)).toBe(false); session.resumeSaving(); session.edit({ text: 'The bank is open.' }); session.lookup({ start: 4, end: 8 }); expect(session.generate(writing)).toBe(false) })
        await act(async () => handlers[0]!.onCompleted({ text: 'Context entry' }))
        await act(async () => { expect(session.generate(writing)).toBe(true); handlers[1]!.onCompleted({ text: 'Story entry' }); session.navigate(-1) })
        expect(session.getForm().contextualLookup).toEqual({ start: 4, end: 8 })
        expect(run.getState().text).toBe('Context entry')
        await act(async () => session.navigate(1))
        expect(session.getForm().contextualLookup).toBeUndefined()
        expect(run.getState().text).toBe('Story entry')
    })
    it('preserves an idle parent, retries the same range and restores both tasks without a request', async () => {
        const text = 'The bank is beside the river bank.'
        await act(async () => { session.edit({ text }); expect(session.lookup({ start: 4, end: 8 })).toBe(true); handlers[0]!.onCompleted({ text: 'First explanation' }) })
        expect(session.form.contextualLookup).toEqual({ start: 4, end: 8 })
        await act(async () => { expect(session.lookup({ start: 4, end: 8 })).toBe(true); handlers[1]!.onCompleted({ text: 'Retried explanation' }) })
        await act(async () => { session.navigate(-1) })
        expect(session.form.text).toBe(text)
        expect(session.form.contextualLookup).toBeUndefined()
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'idle', text: '' })
        await act(async () => { session.navigate(1) })
        expect(run.state).toMatchObject({ text: 'Retried explanation', input: { contextualLookup: { start: 4, end: 8 } } })
        expect(handlers).toHaveLength(2)
    })

    it('cancels a context stream with its latest delta and removes the forward branch for a new occurrence', async () => {
        const text = 'The bank is beside the river bank.'
        await complete(text, 'Ordinary parent')
        await act(async () => { session.lookup({ start: 4, end: 8 }) })
        const old = handlers.at(-1)!
        await act(async () => { old.onDelta('Latest context fragment'); session.navigate(-1); old.onCompleted({ text: 'Late wrong explanation' }) })
        expect(run.state.text).toBe('Ordinary parent')
        await act(async () => { session.navigate(1) })
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'Latest context fragment', input: { contextualLookup: { start: 4, end: 8 } } })
        await act(async () => { session.navigate(-1); session.lookup({ start: text.lastIndexOf('bank'), end: text.lastIndexOf('bank') + 4 }); handlers.at(-1)!.onCompleted({ text: 'River meaning' }) })
        expect(session.canForward).toBe(false)
        expect(handlers).toHaveLength(3)
        expect(cancelled).toHaveBeenCalledTimes(1)
    })

    it.each(['clear', 'exit'] as const)('%s removes the range and preserves a running context for Back', async (operation) => {
        await act(async () => { session.edit({ text: 'The bank is open.' }); session.lookup({ start: 4, end: 8 }); handlers[0]!.onDelta('Latest fragment'); if (operation === 'clear') session.clear(); else session.exitLookup() })
        expect(session.form.contextualLookup).toBeUndefined()
        expect(run.state.status).toBe('idle')
        await act(async () => { session.navigate(-1) })
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'Latest fragment', input: { contextualLookup: { start: 4, end: 8 } } })
        expect(handlers).toHaveLength(1)
    })

    it.each([
        [{ text: 'Other bank text.' }, false], [{ actionId: 'polish' }, false],
        [{ providerId: 'other' }, true], [{ modelId: 'other' }, true], [{ sourceLanguage: 'en' }, true], [{ targetLanguage: 'en' }, true],
    ] as const)('keeps only valid context semantics after editing %j', async (patch, keep) => {
        await act(async () => { session.edit({ text: 'The bank is open.' }); session.lookup({ start: 4, end: 8 }); handlers[0]!.onCompleted({ text: 'Context meaning' }); session.edit(patch) })
        expect(session.form.contextualLookup).toEqual(keep ? { start: 4, end: 8 } : undefined)
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'idle', text: '' })
    })

    it('synchronously rejects invalid, busy and paused lookup attempts without adding a task', async () => {
        await act(async () => {
            session.edit({ text: 'The bank is open.' })
            expect(session.lookup({ start: 0, end: 17 })).toBe(false)
            session.pauseSaving(); expect(session.lookup({ start: 4, end: 8 })).toBe(false)
            session.resumeSaving(); expect(session.lookup({ start: 4, end: 8 })).toBe(true)
            expect(session.lookup({ start: 4, end: 8 })).toBe(false)
        })
        expect(handlers).toHaveLength(1)
    })

    it('bounds a sequence of different ranges to 50 tasks while keeping the current range', async () => {
        let back = 0
        await act(async () => {
            session.edit({ text: 'a'.repeat(100) })
            for (let start = 0; start < 55; start++) { expect(session.lookup({ start, end: start + 1 })).toBe(true); handlers.at(-1)!.onCompleted({ text: `Meaning ${start}` }) }
            while (session.navigate(-1)) back++
        })
        expect(back).toBe(49)
        expect(handlers).toHaveLength(55)
        expect(session.form.contextualLookup).toEqual({ start: 5, end: 6 })
    })
    it('restores A/B and safe result metadata without new requests', async () => {
        await complete('A', 'result A')
        await complete('B', 'result B')
        await act(async () => { session.navigate(-1) })
        expect(session.form.text).toBe('A')
        expect(run.state).toMatchObject({ text: 'result A', input: { text: 'A' }, historyId: 'A', truncated: false, resolution, usage: { outputTokens: 3 } })
        await act(async () => { session.navigate(1) })
        expect(run.state.text).toBe('result B')
        expect(handlers).toHaveLength(2)
    })

    it('captures synchronous partial deltas, cancels a running task and ignores late completion', async () => {
        await complete('A', 'result A')
        await act(async () => { session.edit({ text: 'B' }); session.start() })
        const old = handlers.at(-1)!
        await act(async () => { old.onDelta('latest partial'); session.navigate(-1); old.onDelta('late'); old.onCompleted({ text: 'wrong' }) })
        expect(run.state.text).toBe('result A')
        expect(cancelled).toHaveBeenCalledTimes(1)
        await act(async () => { session.navigate(1) })
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'latest partial', input: { text: 'B' } })
        expect(handlers).toHaveLength(2)
    })

    it('clears a running request, preserves selections and recovers the stopped partial result', async () => {
        await act(async () => { session.edit({ text: 'B', sourceLanguage: 'en' }); session.start(); handlers[0]!.onDelta('partial'); session.clear() })
        expect(session.form).toEqual({ text: '', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'p', modelId: 'm', actionId: 'translate' })
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'idle', text: '' })
        await act(async () => { session.navigate(-1) })
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'partial' })
        expect(handlers).toHaveLength(1)
    })

    it('keeps retries on the same entry and archives a real model change', async () => {
        await complete('same', 'first')
        await act(async () => { session.start(); handlers[1]!.onCompleted({ text: 'retry' }) })
        expect(session.canBack).toBe(false)
        await act(async () => { session.edit({ modelId: 'other' }); session.start(); handlers[2]!.onCompleted({ text: 'other model' }); session.navigate(-1) })
        expect(session.form.modelId).toBe('m')
        expect(run.state.text).toBe('retry')
        expect(handlers).toHaveLength(3)
    })

    it('ends ordered saves on the current draft and hides a late old save failure', async () => {
        let reject!: (reason: unknown) => void
        saveGate = new Promise((_resolve, fail) => { reject = fail })
        await act(async () => { session.edit({ text: 'A' }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(250) })
        await act(async () => { session.edit({ text: 'B', targetLanguage: 'fr' }) })
        saveGate = undefined
        await act(async () => { reject(new Error('old save')); await vi.advanceTimersByTimeAsync(250) })
        expect(saved[0]?.text).toBe('A')
        expect(saved.at(-1)).toMatchObject({ outputRenderingFormat: 'inherit' as const, text: 'B', targetLanguage: 'fr', result: '', status: 'idle' })
        expect(saveFailed).not.toHaveBeenCalled()
        expect(session.form.text).toBe('B')
    })

    it('debounces continuous editing into one captured draft save', async () => {
        await act(async () => { session.edit({ text: 'A' }); await vi.advanceTimersByTimeAsync(100) })
        await act(async () => { session.edit({ text: 'AB', targetLanguage: 'fr' }); await vi.advanceTimersByTimeAsync(100) })
        await act(async () => { session.edit({ text: 'ABC' }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(249) })
        expect(saved).toHaveLength(0)
        await act(async () => { await vi.advanceTimersByTimeAsync(1) })
        expect(saved).toHaveLength(1)
        expect(saved[0]).toMatchObject({ outputRenderingFormat: 'inherit' as const, text: 'ABC', targetLanguage: 'fr', result: '', status: 'idle' })
    })

    it('does not save an over-limit draft and keeps it editable', async () => {
        await act(async () => { session.edit({ text: '😀'.repeat(20_001) }); await vi.advanceTimersByTimeAsync(300) })
        expect(saved).toHaveLength(0)
        expect(session.form.text).toHaveLength(40_002)
        await act(async () => { session.edit({ text: 'valid' }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        expect(saved.at(-1)?.text).toBe('valid')
    })

    it('pauses saves and task changes during consumption, then captures the latest old stream on success', async () => {
        await act(async () => { session.edit({ text: 'A' }); session.start(); session.pauseSaving() })
        await act(async () => {
            handlers[0]!.onDelta('during consumption')
            expect(session.clear()).toBe(false)
            expect(session.edit({ text: 'blocked' })).toBe(false)
            expect(session.navigate(-1)).toBe(false)
            session.open(fromWorkbenchSnapshot({ ...empty, text: 'received', result: 'saved', status: 'completed' }), true)
            session.resumeSaving()
        })
        expect(saved.at(-1)?.text).toBe('received')
        await act(async () => { session.navigate(-1) })
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'during consumption' })
        expect(cancelled).toHaveBeenCalledTimes(1)
    })

    it('retains the active task after a failed consumption and permits further deltas', async () => {
        await act(async () => { session.edit({ text: 'A' }); session.start(); session.pauseSaving(); handlers[0]!.onDelta('before'); session.resumeSaving(); handlers[0]!.onDelta(' after') })
        expect(run.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'streaming', text: 'before after' })
        expect(cancelled).not.toHaveBeenCalled()
    })

    it('reconciles unavailable references without reinterpreting original result provenance', async () => {
        await complete('same', 'old result')
        await act(async () => { session.reconcile({ ...session.form, providerId: 'new', modelId: 'new-model' }) })
        expect(run.state.input?.providerId).toBe('p')
        expect(run.state.resolution?.modelId).toBe('m')
        expect(session.canBack).toBe(false)
        expect(saved.at(-1)?.providerId).toBe('p')
        await act(async () => { session.start() })
        expect(run.state.input?.modelId).toBe('new-model')
    })
})
