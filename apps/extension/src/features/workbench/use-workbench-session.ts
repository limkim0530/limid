import { countCodePoints, isValidContextualLookup, MAX_TRANSLATION_TEXT_CODE_POINTS, translationClientMessageV1Schema, type AutoTargets, type ContextualLookupRange } from '@limid/contracts'
import { isVocabularyGenerationAction, parseVocabularyGenerationTerms } from '@limid/core/vocabulary-generation'
import { isWordLookupTerm } from '@limid/core/word-lookup'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import type { useTranslation } from '../translation/use-translation'
import { validResultSelectionInput } from '../translation/result-selection-input'
import { applyDefaultsNavigation, clearNavigation, createNavigation, editNavigation, moveNavigation, openNavigation, sameTask, updateNavigation, type NavigationState } from './navigation'
import { restorableResult, toWorkbenchSnapshot, workbenchForm, type WorkbenchEntry, type WorkbenchForm } from './snapshot'

interface SessionOptions {
    client: WorkbenchClient
    run: ReturnType<typeof useTranslation>
    initialForm: WorkbenchForm
    /** Opted-in lookup can use the previous completed result while editing one draft. */
    keepCompletedResultOnEdit?: boolean
    /** Stops speech and invalidates task feedback; configuration errors live outside this lifecycle. */
    onTaskChange: () => void
    onSaveFailure: () => void
}

/** One panel's bounded memory session. Persistence only receives its current whitelisted draft. */
export function useWorkbenchSession(options: SessionOptions) {
    const { client, run } = options
    const optionsRef = useRef(options)
    optionsRef.current = options
    const [form, setForm] = useState(() => workbenchForm(options.initialForm))
    const formRef = useRef(form)
    const [navigation, setNavigation] = useState(() => createNavigation({ form, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }))
    const navigationRef = useRef(navigation)
    const [windowId, setWindowId] = useState<number>()
    const windowRef = useRef<number | undefined>(undefined)
    const generation = useRef(0)
    const [taskVersion, setTaskVersion] = useState(0)
    const active = useRef(true)
    const paused = useRef(false)
    const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const { getState, cancel, restore, start: send } = run

    const getForm = useCallback(() => formRef.current, [])
    const getToken = useCallback(() => generation.current, [])
    const isCurrent = useCallback((token: number) => active.current && token === generation.current, [])
    const cancelScheduledSave = useCallback((): void => { clearTimeout(saveTimer.current); saveTimer.current = undefined }, [])
    const capture = useCallback((): WorkbenchEntry => {
        const form = workbenchForm(formRef.current), result = restorableResult(getState())
        const draft = navigationRef.current.entries[navigationRef.current.cursor]?.unrunDraft
        return { form, result, ...(draft ? { unrunDraft: true as const } : {}) }
    }, [getState])
    const invalidate = useCallback((): void => {
        generation.current += 1
        setTaskVersion(generation.current)
        optionsRef.current.onTaskChange()
    }, [])

    const saveCurrent = useCallback((): void => {
        if (paused.current || !active.current || windowRef.current === undefined) return
        const current = capture()
        const snapshot = toWorkbenchSnapshot(current.form, current.result, current.unrunDraft)
        if (countCodePoints(snapshot.text) > MAX_TRANSLATION_TEXT_CODE_POINTS) return
        const token = generation.current
        void client.save(windowRef.current, snapshot).catch(() => { if (isCurrent(token)) optionsRef.current.onSaveFailure() })
    }, [client, capture, isCurrent])

    const publish = useCallback((next: NavigationState): void => {
        const entry = next.entries[next.cursor]
        if (!entry) return
        navigationRef.current = next
        setNavigation(next)
        formRef.current = workbenchForm(entry.form)
        setForm(formRef.current)
        restore(entry.result)
    }, [restore])

    const initialize = useCallback((id: number, entry: WorkbenchEntry): void => {
        // Bootstrap may pause an old client's draft until this current window/entry is ready.
        paused.current = false
        windowRef.current = id
        setWindowId(id)
        invalidate()
        publish(createNavigation(entry))
    }, [invalidate, publish])

    const change = useCallback((operation: (state: NavigationState, current: WorkbenchEntry) => NavigationState, saveImmediately = true): void => {
        cancelScheduledSave()
        const current = capture()
        cancel()
        invalidate()
        publish(operation(navigationRef.current, current))
        if (saveImmediately) saveCurrent()
    }, [cancelScheduledSave, capture, cancel, invalidate, publish, saveCurrent])

    const edit = useCallback((patch: Partial<WorkbenchForm>): boolean => {
        if (paused.current) return false
        const next = workbenchForm({ ...formRef.current, ...patch })
        if ('text' in patch || 'actionId' in patch) delete next.contextualLookup
        if (patch.text !== undefined && patch.text !== formRef.current.text || patch.actionId !== undefined && patch.actionId !== 'translate') delete next.wordLookup
        if (sameTask(formRef.current, next)) return false
        change((state, current) => editNavigation(state, current, next, undefined, optionsRef.current.keepCompletedResultOnEdit), false)
        return true
    }, [change])

    const canApplyDefaults = useCallback((): boolean => {
        const status = getState().status
        return active.current && optionsRef.current.client === client && optionsRef.current.run.start === send
            && !paused.current && windowRef.current !== undefined && status !== 'connecting' && status !== 'streaming'
    }, [client, send, getState])

    /** One explicit edit and at most one branch; neither sends nor reinterprets the old result. */
    const applyDefaults = useCallback((candidate: WorkbenchForm): boolean => {
        const next = workbenchForm(candidate)
        if (!canApplyDefaults() || sameTask(formRef.current, next)
            || next.wordLookup === 'details' && !translationClientMessageV1Schema.safeParse({ version: 1, type: 'translation.start', requestId: 'defaults-preflight', payload: next }).success) return false
        change((state, current) => applyDefaultsNavigation(state, current, next), false)
        return true
    }, [canApplyDefaults, change])

    const clear = useCallback((): boolean => {
        if (paused.current || (!formRef.current.text && !getState().text)) return false
        change(clearNavigation)
        return true
    }, [change, getState])

    const navigate = useCallback((direction: -1 | 1): boolean => {
        const state = navigationRef.current
        if (paused.current || !state.entries[state.cursor + direction]) return false
        change((previous, current) => moveNavigation(previous, current, direction))
        return true
    }, [change])

    const open = useCallback((entry: WorkbenchEntry, receiving = false): void => {
        if (paused.current && !receiving) return
        change((state, current) => openNavigation(state, current, entry))
    }, [change])

    /** Configuration fallback preserves the old result/input and a live request, and never creates a user branch. */
    const reconcile = useCallback((next: WorkbenchForm): boolean => {
        if (sameTask(formRef.current, next)) return false
        cancelScheduledSave()
        invalidate()
        const state = updateNavigation(navigationRef.current, { ...capture(), form: workbenchForm(next) })
        navigationRef.current = state
        setNavigation(state)
        formRef.current = workbenchForm(next)
        setForm(formRef.current)
        saveCurrent()
        return true
    }, [cancelScheduledSave, invalidate, capture, saveCurrent])

    const start = useCallback((forceRefresh = false, autoTargets?: AutoTargets): boolean => {
        const state = getState()
        const current = formRef.current
        if (!active.current || optionsRef.current.client !== client || optionsRef.current.run.start !== send
            || paused.current || windowRef.current === undefined || state.status === 'connecting' || state.status === 'streaming'
            || (current.wordLookup !== undefined && !translationClientMessageV1Schema.safeParse({ version: 1, type: 'translation.start', requestId: 'details-preflight', payload: current }).success)
            || !current.text.trim() || countCodePoints(current.text) > MAX_TRANSLATION_TEXT_CODE_POINTS
            || (isVocabularyGenerationAction(current.actionId ?? '') && !parseVocabularyGenerationTerms(current.text))
            || (current.contextualLookup !== undefined && (current.actionId !== 'translate' || !isValidContextualLookup(current.text, current.contextualLookup)))) return false
        if (current.targetLanguage === 'auto' && autoTargets) {
            const next = workbenchForm({ ...current, autoTargets })
            if (!sameTask(current, next)) {
                change((previous, captured) => editNavigation(previous, captured, next, undefined, optionsRef.current.keepCompletedResultOnEdit), false)
            }
        }
        cancelScheduledSave()
        invalidate()
        // Retrying replaces this entry's result; only input edits or opening another task establish a branch.
        send(workbenchForm(formRef.current), forceRefresh)
        const currentEntry = capture()
        delete currentEntry.unrunDraft
        const next = updateNavigation(navigationRef.current, currentEntry)
        navigationRef.current = next
        setNavigation(next)
        return true
    }, [client, getState, cancelScheduledSave, invalidate, send, capture, change])

    /** Validate before changing navigation; accepting a writing task sends exactly once. */
    const generate = useCallback((candidate: WorkbenchForm): boolean => {
        const state = getState()
        if (!active.current || optionsRef.current.client !== client || optionsRef.current.run.start !== send
            || paused.current || windowRef.current === undefined || state.status === 'connecting' || state.status === 'streaming'
            || !isVocabularyGenerationAction(candidate.actionId ?? '') || candidate.contextualLookup !== undefined
            || !candidate.providerId || !candidate.modelId || !parseVocabularyGenerationTerms(candidate.text)
            || !translationClientMessageV1Schema.safeParse({ version: 1, type: 'translation.start', requestId: 'generation-preflight', payload: candidate }).success) return false
        const next = workbenchForm(candidate)
        cancelScheduledSave()
        const current = capture()
        cancel()
        invalidate()
        if (!sameTask(current.form, next)) {
            publish(openNavigation(navigationRef.current, current, { form: next, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }))
        }
        send(next)
        const currentEntry = capture()
        delete currentEntry.unrunDraft
        const navigation = updateNavigation(navigationRef.current, currentEntry)
        navigationRef.current = navigation
        setNavigation(navigation)
        return true
    }, [client, getState, send, cancelScheduledSave, capture, cancel, invalidate, publish])

    const openLookup = useCallback((next: WorkbenchForm): boolean => {
        const state = getState()
        if (!active.current || optionsRef.current.client !== client || optionsRef.current.run.start !== send
            || paused.current || windowRef.current === undefined || state.status === 'connecting' || state.status === 'streaming') return false
        if (!sameTask(formRef.current, next)) {
            // Explicit lookup preserves even an idle parent draft; retrying the same range stays here.
            change((previous, current) => openNavigation(previous, current, { form: next, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }), false)
        }
        return start()
    }, [client, send, getState, change, start])

    const lookup = useCallback((range: ContextualLookupRange): boolean => isValidContextualLookup(formRef.current.text, range)
        && openLookup(workbenchForm({ ...formRef.current, actionId: 'translate', contextualLookup: range })), [openLookup])

    /** A part of the original on its own, in a task of its own, without the sentence. A single word opens its whole dictionary entry. */
    const translatePart = useCallback((range: ContextualLookupRange): boolean => {
        const form = formRef.current, text = form.text.slice(range.start, range.end), { input, language } = getState()
        return isValidContextualLookup(form.text, range) && openLookup(workbenchForm({ ...form, text, actionId: 'translate', contextualLookup: undefined,
            wordLookup: isWordLookupTerm(text) && form.providerId && form.modelId ? 'details' : undefined,
            // A result kept beside an edited text says nothing about the language of the new text.
            lookupSourceLanguage: input?.text === form.text ? language?.sourceLanguage : undefined }))
    }, [getState, openLookup])

    /** One capture/retire/branch/send; an unrun parent draft stays with its own result. */
    const resultTask = useCallback((candidate: WorkbenchForm, expectedInput: ReturnType<typeof getState>['input'], expectedText?: string): boolean => {
        const state = getState()
        if (!active.current || optionsRef.current.client !== client || optionsRef.current.run.start !== send
            || paused.current || windowRef.current === undefined || state.status !== 'completed' || state.input !== expectedInput
            || expectedText !== undefined && state.text !== expectedText
            || !translationClientMessageV1Schema.safeParse({ version: 1, type: 'translation.start', requestId: 'result-preflight', payload: candidate }).success) return false
        const next = workbenchForm(candidate)
        cancelScheduledSave()
        const current = capture()
        cancel()
        invalidate()
        publish(openNavigation(navigationRef.current, current, { form: next, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }))
        send(next)
        const navigation = updateNavigation(navigationRef.current, capture())
        navigationRef.current = navigation
        setNavigation(navigation)
        return true
    }, [client, getState, send, cancelScheduledSave, capture, cancel, invalidate, publish])

    const exitLookup = useCallback((): boolean => {
        if (!active.current || paused.current || !formRef.current.contextualLookup) return false
        const next = workbenchForm(formRef.current)
        delete next.contextualLookup
        next.actionId = 'translate'
        change((previous, current) => openNavigation(previous, current, { form: next, result: { status: 'idle', text: '', outputRenderingFormat: 'inherit' } }))
        return true
    }, [change])

    const pauseSaving = useCallback((): void => { paused.current = true; cancelScheduledSave() }, [cancelScheduledSave])
    const resumeSaving = useCallback((): void => { paused.current = false; saveCurrent() }, [saveCurrent])

    useEffect(() => {
        cancelScheduledSave()
        if (windowId === undefined || paused.current) return
        // Capture now, never combine a later task's fields inside the timer callback.
        const snapshot = toWorkbenchSnapshot(form, run.state, navigationRef.current.entries[navigationRef.current.cursor]?.unrunDraft)
        if (countCodePoints(snapshot.text) > MAX_TRANSLATION_TEXT_CODE_POINTS) return
        const token = generation.current
        saveTimer.current = setTimeout(() => {
            void client.save(windowId, snapshot).catch(() => { if (isCurrent(token)) optionsRef.current.onSaveFailure() })
        }, 250)
        return cancelScheduledSave
    }, [form, run.state, windowId, taskVersion, client, cancelScheduledSave, isCurrent])

    useEffect(() => {
        active.current = true
        const pageHide = (): void => {
            cancelScheduledSave()
            saveCurrent()
            cancel()
            invalidate()
        }
        window.addEventListener('pagehide', pageHide)
        return () => {
            active.current = false
            generation.current += 1
            cancelScheduledSave()
            window.removeEventListener('pagehide', pageHide)
        }
    }, [cancelScheduledSave, saveCurrent, cancel, invalidate])

    return {
        form, taskVersion, initialize, edit, applyDefaults, canApplyDefaults, clear, navigate, open, reconcile, start, generate, lookup, translatePart, exitLookup,
        wordDetails: (candidate: WorkbenchForm, input: ReturnType<typeof getState>['input']) => candidate.wordLookup === 'details' && resultTask(candidate, input),
        resultSelection: (candidate: WorkbenchForm, input: ReturnType<typeof getState>['input'], text: string) => validResultSelectionInput(candidate) && resultTask(candidate, input, text),
        getForm, getToken, isCurrent, pauseSaving, resumeSaving,
        canBack: navigation.cursor > 0, canForward: navigation.cursor < navigation.entries.length - 1,
        hasUnrunDraft: navigation.entries[navigation.cursor]?.unrunDraft === true,
    }
}
