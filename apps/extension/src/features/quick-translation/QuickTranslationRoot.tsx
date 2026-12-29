import type { ContextualLookupRange, QuickCardLayout, SettingsProjectionV1, TranslationStartMessageV1 } from '@limid/contracts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { failureText, isPublicErrorCarrier } from '../../i18n/describe-error'
import { commonMessages } from '../../i18n/messages/common'
import { quickMessages } from '../../i18n/messages/quick'
import { useMessages } from '../../i18n/react'
import type { QuickVocabularyClient } from '../../platform/chrome/runtime/quick-vocabulary-client'
import type { RuntimeRequestClient } from '../../platform/chrome/runtime/runtime-request-client'
import { subscribeSettingsProjection } from '../../platform/chrome/runtime/settings-notifications'
import type { TranslationPortClient } from '../../platform/chrome/runtime/translation-port-client'
import type { WorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import type { SpeechSynthesizer } from '../../platform/web-speech/web-speech-synthesizer'
import type { SelectionSnapshot } from '../selection/selection-snapshot'
import type { SelectionWriteback, SelectionWritebackFailure } from '../selection/selection-writeback'
import { resolveSpeechLanguage, sourceSpeechLanguage } from '../speech/speech-language'
import { useSpeech } from '../speech/use-speech'
import { useInlineResultSpeech } from '../speech/use-inline-result-speech'
import QuickMarkdownView from '../markdown/QuickMarkdownView'
import { CardError, CardRecovery } from '../translation/CardFailure'
import { cardDirection, ResultLanguageNotes } from '../translation/ResultLanguage'
import { TargetLanguageMenu } from '../translation/TargetLanguageMenu'
import { ResultViewContent } from '../translation/ResultViewContent'
import { resultSpeechText } from '../translation/result-speech-text'
import { HistorySaveWarning } from '../translation/HistorySaveWarning'
import { isMarkdownOutput } from '../translation/output-rendering'
import { pageTarget, requestPageModel, SITE_MODEL_GONE } from '../translation/page-model'
import { PageModelNote } from '../translation/PageModelNote'
import { useWordHover } from '../word-hover/use-word-hover'
import type { ContextualLookupUiHandle, LookupTicket } from '../contextual-lookup/contextual-lookup-ui-api'
import { ResultSelectionControls } from '../contextual-lookup/ResultSelectionControls'
import { resultSelectionInput } from '../translation/result-selection-input'
import { useTranslation } from '../translation/use-translation'
import { QuickActionMenu } from './QuickActionMenu'
import { collectSourceLanguage } from '../vocabulary/collect-language'
import { useCollect } from '../vocabulary/use-collect'
import { useCardFrame } from './QuickCardShell'
import { StarIcon, CheckIcon, CopyIcon, PanelIcon, RefreshIcon, SpeakerIcon, StopIcon, WriteBackIcon } from '../../ui/icons'
import { createQuickDisplayStore, type QuickDisplayStore } from './quick-display-store'
import { copyQuickInput, copyQuickResult, QUICK_RESULT_LIMIT } from './quick-navigation'
import type { QuickTaskActivation, QuickTaskBinding } from './quick-navigation-session'
import { QuickContextualLookupControls } from './QuickContextualLookupControls'
import { normalizeQuickLookup, sameQuickLookup, validQuickLookup } from './quick-contextual-lookup'
import { createQuickPageActivity, type QuickPageActivity } from './quick-page-activity'

export interface QuickTranslationRootProps {
    selection: SelectionSnapshot
    translation: TranslationPortClient
    runtime: RuntimeRequestClient
    workbench: WorkbenchClient
    vocabulary: QuickVocabularyClient
    speech: SpeechSynthesizer
    onClose: () => void
    onLayout?: () => void
    /** Writes at the page's live editable caret; the card shows the button only while one exists. */
    writeback?: SelectionWriteback
    task?: QuickTaskActivation
    display?: QuickDisplayStore
    activity?: QuickPageActivity
    /** Effective layout. Compact keeps the result and its primary actions. */
    layout?: QuickCardLayout
    /** The kernel cut the selection text at `QUICK_SELECTION_LIMIT` code points. */
    truncated?: boolean
}

const LOOKUP_SPEECH_TARGET = 'inline:quick-selected-word'
type CopyTarget = 'original' | 'term' | 'translation'
interface QuickCopyOperation {
    target: CopyTarget
    lifecycle: object
    attempt: object
    source: { runtime: RuntimeRequestClient; translation: TranslationPortClient; text: string; actionId: string | undefined }
    input: TranslationStartMessageV1['payload'] | undefined
    text: string
}
interface QuickCopyFeedback {
    operation: QuickCopyOperation
    kind: 'copied' | 'unavailable'
}
/**
 * Mirrors `MAX_HISTORY_RESULT_LENGTH`. A value import from contracts would pull its schemas into the Quick UI
 * bundle, so the card keeps type-only imports; a test asserts both agree.
 */
export { QUICK_RESULT_LIMIT } from './quick-navigation'
/** Mirrors `MAX_TRANSLATION_TEXT_CODE_POINTS`, the kernel's cut for over-long selections; a test asserts both agree. */
export const QUICK_SELECTION_LIMIT = 20_000

const noCaretUpdates = (): (() => void) => () => undefined

/**
 * The content area of the selection card: one selection, its request and everything derived from it. The shell
 * remounts it for every in-place refresh, so a new selection never shares state with the previous one; only
 * its header controls render into the stable shell.
 */
export function QuickTranslationRoot({ selection, translation, runtime, workbench, vocabulary, speech, onClose, onLayout, writeback, task, display: cardDisplay, activity: cardActivity, layout = 'standard', truncated = false }: QuickTranslationRootProps) {
    const common = useMessages(commonMessages)
    const quick = useMessages(quickMessages)
    const frame = useCardFrame()
    const ownedActivity = useMemo(() => createQuickPageActivity(true), [])
    const activity = cardActivity ?? ownedActivity
    const { active } = useSyncExternalStore(activity.subscribe, activity.getSnapshot)
    const caret = useSyncExternalStore(writeback?.subscribe ?? noCaretUpdates, () => writeback?.available() ?? false)
    const { state, getState, start: send, cancel, restore, fail, busy } = useTranslation(translation, task?.mode === 'restore' ? task.entry.result : undefined)
    const [copyFeedback, setCopyFeedback] = useState<QuickCopyFeedback>()
    const [preparing, setPreparing] = useState(task?.mode !== 'restore' && active)
    const preparingRef = useRef(preparing)
    const [actionId, setActionId] = useState<string | undefined>(task?.entry.actionChoice)
    const [pageAction, setPageAction] = useState<SettingsProjectionV1['pageAction']>(task?.entry.defaultAction)
    const pageActionRef = useRef(pageAction)
    const [pageModel, setPageModel] = useState(task?.entry.pageModel)
    const pageModelRef = useRef(pageModel)
    const [replacing, setReplacing] = useState(false)
    const replacingRef = useRef(false)
    const [replaceError, setReplaceError] = useState<SelectionWritebackFailure>()
    const preparation = useRef<{ owner: object; attempt: object; epoch: number; sent: boolean } | undefined>(undefined)
    const [suspendedRequest, setSuspendedRequest] = useState(task?.mode !== 'restore' && !active)
    const [pagePreview, setPagePreview] = useState(false)
    const [transferring, setTransferring] = useState(false)
    const transferringRef = useRef(false)
    const [transferError, setTransferError] = useState<unknown>()
    const contextualLookup = task?.entry.contextualLookup
    const derivedInput = task?.entry.derivedInput
    const details = derivedInput?.wordLookup === 'details'
    const wordRoot = useRef<HTMLDivElement>(null)
    const dismissWords = useRef<(() => void) | undefined>(undefined)
    const retireWords = useRef<(() => void) | undefined>(undefined)
    const [menuOpen, setMenuOpen] = useState(false)
    const actionButton = useRef<HTMLButtonElement>(null)
    const [targetOpen, setTargetOpen] = useState(false)
    const targetButton = useRef<HTMLButtonElement>(null)
    const targetChoice = task?.entry.targetChoice
    const [lookupUi, setLookupUi] = useState<ContextualLookupUiHandle>()
    const dismissLayer = useRef<() => boolean>(() => false)
    const lookupIdentity = useRef<HTMLDivElement>(null)
    const [composing, setComposing] = useState(false)
    const composingRef = useRef(false)
    const cancelLookupUi = useRef<(() => void) | undefined>(undefined)
    const resultUi = useRef<ContextualLookupUiHandle | undefined>(undefined)
    const suspendLookupUi = useRef<(() => void) | undefined>(undefined)
    const suspend = useRef<(() => void) | undefined>(undefined)
    const clearCandidate = useCallback((): void => { cancelLookupUi.current?.(); resultUi.current?.cancelPending() }, [])
    const selectionSource = useMemo(() => ({ text: selection.text, capturedAt: selection.capturedAt }), [selection.text, selection.capturedAt])
    const lookupUiOwner = useMemo(() => ({}), [runtime, translation, selectionSource, task])
    const ownedDisplay = useMemo(createQuickDisplayStore, [runtime, translation, selectionSource])
    const display = cardDisplay ?? ownedDisplay
    const { speech: speechSettings, rendering, actions, autoTargets, revision, settingsChanged } = useSyncExternalStore(display.subscribe, display.getSnapshot)
    const reader = useSpeech(speech, speechSettings)
    const readerRef = useRef(reader)
    readerRef.current = reader
    const lastInput = useRef<TranslationStartMessageV1['payload'] | undefined>(state.input)
    const mounted = useRef(true)
    // Render-time source checks also cover the gap before the previous passive effects are cleaned up.
    const source = useRef({ runtime, translation, selection: selectionSource, text: selection.text, actionId })
    source.current = { runtime, translation, selection: selectionSource, text: selection.text, actionId }
    const lifecycle = useRef<object | undefined>(undefined)
    const attempt = useRef<object | undefined>(undefined)
    const copyOperation = useRef<QuickCopyOperation | undefined>(undefined)
    const isCurrentCopy = useCallback((operation: QuickCopyOperation): boolean => {
        const current = getState()
        return (!task || task.current()) && lifecycle.current === operation.lifecycle && attempt.current === operation.attempt
            && source.current.runtime === operation.source.runtime && source.current.translation === operation.source.translation
            && source.current.text === operation.source.text && source.current.actionId === operation.source.actionId
            && copyOperation.current === operation && (operation.target !== 'translation' || current.input === operation.input && current.text === operation.text)
    }, [getState, task])
    const copyStatus = copyFeedback && isCurrentCopy(copyFeedback.operation) ? copyFeedback.kind : undefined
    const matchesContextInput = (input: TranslationStartMessageV1['payload'] | undefined): boolean => !contextualLookup || !!input
        && input.text === selection.text && input.actionId === 'translate' && sameQuickLookup(input.contextualLookup, contextualLookup)
    const collect = useCollect(vocabulary, {
        term: contextualLookup && matchesContextInput(state.input) ? state.input?.text.slice(contextualLookup.start, contextualLookup.end) ?? '' : selection.text,
        description: state.text,
        ready: state.status === 'completed' && matchesContextInput(state.input),
        sourceLanguage: collectSourceLanguage(state),
        targetLanguage: state.language?.targetLanguage ?? (state.input?.targetLanguage === 'auto' ? undefined : state.input?.targetLanguage) ?? 'zh-Hans',
    })
    const compact = layout === 'compact' && !contextualLookup && !details

    useLayoutEffect(() => {
        // Collapsing can remove a composing field before compositionend.
        if (compact) { composingRef.current = false; setComposing(false) }
    }, [compact])
    useLayoutEffect(() => {
        const current = {}
        lifecycle.current = current
        mounted.current = true
        preparingRef.current = task?.mode !== 'restore' && activity.getSnapshot().active
        if (task?.mode === 'restore') attempt.current = {}
        replacingRef.current = false
        transferringRef.current = false
        preparation.current = undefined
        composingRef.current = false
        clearCandidate()
        setComposing(false)
        setReplacing(false)
        setTransferring(false)
        return () => {
            if (lifecycle.current !== current) return
            lifecycle.current = undefined
            attempt.current = undefined
            preparation.current = undefined
            copyOperation.current = undefined
            mounted.current = false
        }
    }, [runtime, translation, selectionSource, task, clearCandidate])

    const readLifecycle = lifecycle.current
    const readAttempt = attempt.current
    const taskCurrent = useCallback((): boolean => (!task || task.current()) && !!readLifecycle && !!readAttempt && lifecycle.current === readLifecycle && attempt.current === readAttempt
        && source.current.runtime === runtime && source.current.translation === translation && source.current.selection === selectionSource && source.current.actionId === actionId,
    [readLifecycle, readAttempt, runtime, translation, selectionSource, actionId, task])
    const inlineSource = useMemo(() => ({ runtime, translation, speech, selection: selectionSource }), [runtime, translation, speech, selectionSource])
    const inlineOwner = useMemo(() => ({ current: () => activity.getSnapshot().active && taskCurrent() && !preparingRef.current && !replacingRef.current && !transferringRef.current }), [taskCurrent, activity])
    const inlineSpeech = useInlineResultSpeech({ reader, result: state, getState, source: inlineSource, owner: inlineOwner,
        disabled: !active || preparing || replacing || transferring })

    suspend.current = (): void => {
        suspendLookupUi.current?.()
        clearCandidate()
        retireWords.current?.()
        setPagePreview(false)
        setMenuOpen(false)
        setTargetOpen(false)
        inlineSpeech.retire()
        const reading = reader.getState().operation
        if (reading) reader.stop(reading)
        if (preparation.current && !preparation.current.sent) {
            preparation.current = undefined
            preparingRef.current = false
            setPreparing(false)
            setSuspendedRequest(true)
        }
        composingRef.current = false
        setComposing(false)
    }
    useLayoutEffect(() => activity.subscribe(() => { if (!activity.getSnapshot().active) suspend.current?.() }), [activity])

    const start = useCallback(async (trigger: 'explicit' | 'refresh' = 'explicit'): Promise<void> => {
        if (!activity.getSnapshot().active) return
        clearCandidate()
        const owner = lifecycle.current
        const matchesSource = (): boolean => (!task || task.current()) && source.current.runtime === runtime && source.current.translation === translation && source.current.selection === selectionSource && source.current.text === selection.text && source.current.actionId === actionId
        const status = getState().status
        if (!owner || !matchesSource() || replacingRef.current || transferringRef.current || composingRef.current
            || contextualLookup && preparingRef.current && !!attempt.current || status === 'connecting' || status === 'streaming') return
        const current = {}
        const ticket = { owner, attempt: current, epoch: activity.getSnapshot().epoch, sent: false }
        if (task && !task.beginAttempt(current)) return
        retireWords.current?.()
        attempt.current = current
        preparation.current = ticket
        preparingRef.current = true
        clearCandidate()
        inlineSpeech.retire()
        const reading = reader.getState().operation
        if (reading) reader.stop(reading)
        cancel()
        const displayMarker = display.begin()
        const isCurrent = (): boolean => preparation.current === ticket && lifecycle.current === owner && attempt.current === current && matchesSource()
            && (ticket.sent || activity.getSnapshot().active && activity.getSnapshot().epoch === ticket.epoch)
        setPreparing(true)
        copyOperation.current = undefined
        setCopyFeedback(undefined)
        setReplaceError(undefined)
        setSuspendedRequest(false)
        try {
            const path = location.pathname
            const projection = await runtime.getSettingsProjection(path.length <= 4096 ? path : undefined)
            if (!isCurrent()) return
            // A later Port only supersedes display adoption; this get still owns the site's request defaults.
            display.adoptGet(displayMarker, projection)
            const adoptPageAction = (): void => {
                pageActionRef.current = projection.pageAction
                setPageAction(projection.pageAction)
            }
            if (!projection.hasDefaultProvider && !derivedInput) {
                if (!getState().input) adoptPageAction()
                fail({ code: 'CONFIG_INVALID', message: 'No translation provider is configured yet.', retryable: false, reason: 'provider-missing' })
                return
            }
            const previousAction = trigger === 'refresh' ? lastInput.current?.actionId : undefined
            const retainedAction = previousAction && projection.actions.some(action => action.id === previousAction) ? previousAction : undefined
            const payload: TranslationStartMessageV1['payload'] = derivedInput ? copyQuickInput({ ...derivedInput,
                ...(!details ? { autoTargets: projection.translation.autoTargets,
                    providerId: derivedInput.providerId ?? projection.defaultProviderId, modelId: derivedInput.modelId ?? projection.defaultModelId } : {}) }) : copyQuickInput({
                text: selection.text, ...projection.translation, ...(targetChoice === undefined ? {} : { targetLanguage: targetChoice }), actionId: contextualLookup ? 'translate'
                    : actionId ?? retainedAction ?? projection.pageAction?.id ?? 'translate',
                ...(contextualLookup ? { contextualLookup: { start: contextualLookup.start, end: contextualLookup.end } } : {}),
                ...pageTarget(projection),
            })
            if (task && !task.acceptInput(payload, current)) return
            // Capture the previous entry with its own Action metadata before adopting a changed request's defaults.
            if (!retainedAction) adoptPageAction()
            lastInput.current = payload
            const chosen = requestPageModel(projection, payload)
            pageModelRef.current = chosen === 'missing' ? undefined : chosen
            setPageModel(pageModelRef.current)
            if (chosen === 'missing') { fail(SITE_MODEL_GONE, payload); return }
            if (payload.contextualLookup && readerRef.current.available && display.getSnapshot().rendering.readLookupAloud) {
                const term = payload.text.slice(payload.contextualLookup.start, payload.contextualLookup.end)
                readerRef.current.speak(LOOKUP_SPEECH_TARGET, term, resolveSpeechLanguage(payload.sourceLanguage, term))
            }
            ticket.sent = true
            send(payload, trigger === 'refresh')
        } catch (reason) {
            const frameFailure = isPublicErrorCarrier(reason) && (reason.error.reason === 'frame-context-unavailable' || reason.error.reason === 'site-policy-disabled')
            if (isCurrent()) fail(frameFailure ? reason.error : { code: 'CONFIG_INVALID', message: 'Could not read extension settings. Open settings to check your configuration.', retryable: true, reason: 'settings-read-failed' })
        } finally {
            if (isCurrent()) { preparation.current = undefined; preparingRef.current = false; setPreparing(false) }
        }
    }, [runtime, translation, selectionSource, actionId, targetChoice, contextualLookup, derivedInput, details, send, fail, cancel, getState, inlineSpeech.retire, reader.getState, reader.stop, display, task, clearCandidate, activity])

    useEffect(() => {
        if (cardDisplay) return
        const owner = lifecycle.current
        if (!owner) return
        return subscribeSettingsProjection((projection) => {
            if (lifecycle.current !== owner || source.current.runtime !== runtime || source.current.translation !== translation || source.current.selection !== selectionSource || source.current.text !== selection.text) return
            display.receive(projection)
        })
    }, [runtime, translation, selectionSource, display, cardDisplay])

    useEffect(() => { if (task?.mode !== 'restore') void start() }, [start, task])

    useLayoutEffect(() => {
        if (!task) return
        const owner = lifecycle.current
        const binding: QuickTaskBinding = {
            capture: () => ({ result: copyQuickResult(getState(), preparingRef.current), ...(pageActionRef.current ? { defaultAction: pageActionRef.current } : {}),
                ...(pageModelRef.current ? { pageModel: pageModelRef.current } : {}) }),
            canNavigate: () => activity.getSnapshot().active && !replacingRef.current && !transferringRef.current,
            canLookup: () => activity.getSnapshot().active && !preparingRef.current && !composingRef.current && getState().status !== 'connecting' && getState().status !== 'streaming',
            dismissLayer: () => dismissLayer.current(),
            suspendTransient: () => { if (lifecycle.current === owner) suspend.current?.() },
            retire: () => {
                if (lifecycle.current !== owner) return
                clearCandidate()
                retireWords.current?.()
                lifecycle.current = undefined
                attempt.current = undefined
                preparation.current = undefined
                copyOperation.current = undefined
                mounted.current = false
                inlineSpeech.retire()
                const reading = reader.getState().operation
                if (reading) reader.stop(reading)
                cancel()
                collect.reset()
                replacingRef.current = false
                transferringRef.current = false
            },
        }
        const unregister = task.register(binding)
        return () => { unregister(); binding.retire() }
    }, [task, getState, cancel, inlineSpeech.retire, reader.getState, reader.stop, collect.reset, activity])

    useLayoutEffect(() => { clearCandidate() }, [state.input, actionId, clearCandidate])
    useLayoutEffect(() => {
        if (!activity.getSnapshot().active || task?.mode !== 'new') return
        if (contextualLookup || details) lookupIdentity.current?.focus()
        else if (derivedInput) wordRoot.current?.parentElement?.focus()
    }, [task, contextualLookup, derivedInput, details, activity])

    const lookupBlocked = (): boolean => !activity.getSnapshot().active || !task || !taskCurrent() || !lifecycle.current || preparingRef.current
        || replacingRef.current || transferringRef.current || composingRef.current || getState().status === 'connecting' || getState().status === 'streaming'
    const normalizeRange = (start: number, end: number): ContextualLookupRange | undefined => !lookupBlocked()
        ? normalizeQuickLookup(selection.text, start, end) : undefined
    const captureLookupOwner = (): (() => boolean) => {
        const input = getState().input, owner = lifecycle.current, revision = display.getSnapshot().revision, epoch = activity.getSnapshot().epoch
        return () => !lookupBlocked() && display.getSnapshot().revision === revision
            && activity.getSnapshot().epoch === epoch
            && input === getState().input && owner === lifecycle.current && selectionSource === source.current.selection
    }
    const queryLookup = (range: ContextualLookupRange, automatic = false): boolean => {
        clearCandidate()
        if (lookupBlocked() || !task || !validQuickLookup(selection.text, range)) return false
        if (automatic && sameQuickLookup(contextualLookup, range)) return false
        clearCandidate()
        const result = task.chooseLookup({ start: range.start, end: range.end })
        if (result === 'current') void start()
        return result === 'opened' || result === 'current'
    }
    const captureLookup = (selected: ContextualLookupRange): LookupTicket | undefined => {
        const range = normalizeRange(selected.start, selected.end)
        if (!range || !sameQuickLookup(range, selected) || sameQuickLookup(contextualLookup, range)) return
        const owner = captureLookupOwner()
        const current = (): boolean => display.getSnapshot().rendering.lookupAutomatically && owner()
        return { key: `${range.start}:${range.end}`, current,
            submit: () => current() && queryLookup(range, true),
        }
    }
    const fullText = (): void => {
        if (lookupBlocked() || !contextualLookup) return
        clearCandidate()
        task?.chooseAction('translate')
    }
    const selectedTerm = contextualLookup ? selection.text.slice(contextualLookup.start, contextualLookup.end) : undefined
    const pageSource = task?.pageContext()
    const listenLookup = (): void => {
        if (!activity.getSnapshot().active || !taskCurrent() || preparingRef.current || replacingRef.current || transferringRef.current || composingRef.current || !selectedTerm) return
        const now = reader.getState()
        if (now.status === 'speaking' && now.target === LOOKUP_SPEECH_TARGET) { reader.stop(now.operation); return }
        if (getState().status === 'connecting' || getState().status === 'streaming') return
        reader.speak(LOOKUP_SPEECH_TARGET, selectedTerm, resolveSpeechLanguage(getState().input?.sourceLanguage, selectedTerm))
    }

    useLayoutEffect(() => {
        // A same-tick Copy may already own the new text/input. Retire only a snapshot that no longer matches.
        if (copyOperation.current && !isCurrentCopy(copyOperation.current)) {
            copyOperation.current = undefined
            setCopyFeedback(undefined)
        }
    }, [state.text, state.input, isCurrentCopy])

    // The card's `data-status` belongs to the shell; this content reports its own.
    useLayoutEffect(() => { frame.setStatus(state.status) }, [frame, state.status])
    useLayoutEffect(() => { onLayout?.() }, [state.status, state.text.length, copyStatus, transferError, replaceError, settingsChanged, reader.state.status, collect.state.status, collect.state.error, common.locale, layout, rendering.markdown, state.outputRenderingFormat, pagePreview, onLayout])

    // Explanations and dictionary entries are never insertable text; any other completed result may be written at the caret.
    const writable = !contextualLookup && !details
    const canReplace = writable && !preparing && state.input?.actionId === (actionId ?? pageAction?.id ?? 'translate') && state.status === 'completed' && !state.truncated && !state.resolution?.dictionary && !!state.text.trim()
    const replace = async (): Promise<void> => {
        clearCandidate()
        if (!activity.getSnapshot().active || !writeback || !taskCurrent() || preparingRef.current || !canReplace || replacingRef.current || transferringRef.current) return
        const current = getState()
        if (current.status !== 'completed' || current.truncated || current.resolution?.dictionary || !current.text.trim()) return
        retireWords.current?.()
        replacingRef.current = true
        task?.changed()
        const reading = reader.getState().operation
        inlineSpeech.retire()
        setReplacing(true)
        setReplaceError(undefined)
        try {
            const result = await writeback.replace(current.text)
            if (!taskCurrent()) return
            if (result.ok) { if (reading) reader.stop(reading); onClose() }
            else setReplaceError(result.reason)
        } catch {
            if (taskCurrent()) setReplaceError('rejected')
        } finally {
            if (taskCurrent()) { replacingRef.current = false; setReplacing(false); task?.changed() }
        }
    }

    const copy = async (target: CopyTarget): Promise<void> => {
        clearCandidate()
        const owner = lifecycle.current
        const currentAttempt = attempt.current
        if (!activity.getSnapshot().active || !owner || !currentAttempt || task && !task.current() || source.current.runtime !== runtime || source.current.translation !== translation
            || source.current.text !== selection.text || source.current.actionId !== actionId) return
        const current = getState()
        const text = target === 'original' ? selection.text : target === 'term' ? selectedTerm : current.text
        if (!text) return
        const operation: QuickCopyOperation = {
            target,
            lifecycle: owner, attempt: currentAttempt,
            source: { runtime, translation, text: selection.text, actionId },
            input: current.input, text,
        }
        dismissWords.current?.()
        copyOperation.current = operation
        setCopyFeedback(undefined)
        try {
            await navigator.clipboard.writeText(operation.text)
            if (isCurrentCopy(operation)) setCopyFeedback({ operation, kind: 'copied' })
        } catch {
            if (isCurrentCopy(operation)) setCopyFeedback({ operation, kind: 'unavailable' })
        }
    }
    const listen = (target: 'source' | 'result'): void => {
        if (!activity.getSnapshot().active || !taskCurrent() || preparingRef.current || replacingRef.current || transferringRef.current) return
        dismissWords.current?.()
        const now = reader.getState()
        if (now.status === 'speaking' && now.target === target) { reader.stop(now.operation); return }
        const current = getState()
        if (target === 'source') reader.speak('source', selection.text, sourceSpeechLanguage(current.input?.sourceLanguage, current.language, selection.text))
        else if (current.status !== 'connecting' && current.status !== 'streaming') reader.speak('result', resultSpeechText(current), current.language?.targetLanguage ?? current.input?.targetLanguage)
    }
    const transfer = async (): Promise<void> => {
        clearCandidate()
        if (!activity.getSnapshot().active || !taskCurrent() || transferringRef.current || replacingRef.current || derivedInput && preparingRef.current || contextualLookup && (preparingRef.current || getState().input !== undefined && !matchesContextInput(getState().input))) return
        retireWords.current?.()
        transferringRef.current = true
        task?.changed()
        inlineSpeech.retire()
        setTransferring(true)
        setTransferError(undefined)
        const current = getState()
        const input = current.input
        const resolution = current.resolution
        try {
            await workbench.handoff({
                text: input?.text ?? selection.text,
                sourceLanguage: input?.sourceLanguage ?? 'auto',
                targetLanguage: input?.targetLanguage ?? 'zh-Hans',
                ...(input?.targetLanguage === 'auto' && input.autoTargets ? { autoTargets: { ...input.autoTargets } } : {}),
                ...(input?.lookupSourceLanguage ? { lookupSourceLanguage: input.lookupSourceLanguage } : {}),
                ...(current.language ? { language: { ...current.language } } : {}),
                ...(resolution ? { providerId: resolution.providerId, modelId: resolution.modelId } : input?.providerId ? { providerId: input.providerId, ...(input.modelId ? { modelId: input.modelId } : {}) } : {}),
                actionId: resolution?.actionId ?? input?.actionId ?? 'translate',
                ...(contextualLookup ? { contextualLookup: { start: contextualLookup.start, end: contextualLookup.end } } : {}),
                ...(input?.wordLookup === 'details' ? { wordLookup: 'details' } : {}),
                result: current.text.slice(0, QUICK_RESULT_LIMIT),
                outputRenderingFormat: current.outputRenderingFormat,
                ...(current.text.length > QUICK_RESULT_LIMIT ? { resultTruncated: true } : current.truncated === undefined ? {} : { resultTruncated: current.truncated }),
                status: current.status === 'connecting' || current.status === 'streaming' ? 'cancelled' : current.status,
            })
            if (taskCurrent()) { cancel(); onClose() }
        } catch (reason) {
            if (taskCurrent()) setTransferError(reason ?? new Error('handoff failed'))
        } finally { if (taskCurrent()) { transferringRef.current = false; setTransferring(false); task?.changed() } }
    }
    const wordInput = state.input
    const wordProvider = state.resolution?.providerId ?? wordInput?.providerId
    const wordModel = state.resolution?.modelId ?? wordInput?.modelId
    const wordOwner = useMemo(() => ({}), [wordInput, state.text, runtime, translation, vocabulary, speech, task, readLifecycle, readAttempt, revision])
    const words = useWordHover(task && !lookupBlocked() && rendering.wordHover && revision !== undefined && state.status === 'completed' && state.text && wordInput && wordProvider && wordModel ? {
        owner: wordOwner, revision, providerId: wordProvider, modelId: wordModel, targetLanguage: wordInput.targetLanguage, locale: common.locale,
        autoTargets: wordInput.autoTargets, lookupSourceLanguage: state.language?.targetLanguage,
        presentation: [layout, rendering.markdown, state.outputRenderingFormat].join(),
        current: () => inlineOwner.current() && !composingRef.current && display.getSnapshot().revision === revision
            && display.getSnapshot().rendering.wordHover && getState().input === wordInput && getState().text === state.text,
        lookupId: (term, sourceLanguage) => vocabulary.lookup(term, sourceLanguage).then(item => item?.id),
        collect: entry => vocabulary.collect(entry).then(({ item }) => item.id),
        forget: id => vocabulary.forget(id),
        subscribe: vocabulary.subscribe,
        reader: { available: reader.available, getState: reader.getState, stop: reader.stop, speak: reader.speak },
        openDetails: input => task.chooseWordDetails(input),
    } : undefined, wordRoot)
    retireWords.current = words.retire
    dismissWords.current = words.dismiss
    const resultOwner = useMemo(() => ({}), [wordOwner, layout, rendering.markdown, state.outputRenderingFormat, pagePreview])
    const resultCurrent = (): boolean => !pagePreview && !lookupBlocked() && getState().status === 'completed'
        && getState().input === wordInput && getState().text === state.text && display.getSnapshot().revision === revision
    const captureResult = (text: string): LookupTicket | undefined => {
        if (!task || !resultCurrent()) return
        const proof = getState()
        return { key: text, current: resultCurrent,
            submit: () => resultCurrent() && task.chooseResultSelection(resultSelectionInput(text, proof, {}), proof) }
    }
    /** A single word opens its whole dictionary entry. Anything else, or a word while no model is known, is ordinary text. */
    const translatePart = (range: ContextualLookupRange): void => {
        if (lookupBlocked()) return
        clearCandidate()
        if (wordInput && task?.chooseWordDetails({ ...wordInput, text: selection.text.slice(range.start, range.end), actionId: 'translate', contextualLookup: undefined, wordLookup: 'details',
            providerId: wordProvider, modelId: wordModel, lookupSourceLanguage: state.language?.sourceLanguage })) return
        if (task?.choosePart(range)) frame.focusHandle()
    }
    const speakingSource = reader.speaking && reader.state.target === 'source'
    const speakingResult = reader.speaking && reader.state.target === 'result'
    const speakingLookup = reader.speaking && reader.state.target === LOOKUP_SPEECH_TARGET
    const listenLabel = speakingSource ? common.t('action.stopReading') : common.t('action.listenToOriginal')
    const retry = (state.status === 'failed' || state.status === 'cancelled' || suspendedRequest) && state.error?.code !== 'CONTENT_BLOCKED'
    const rerun = (): void => { frame.focusHandle(); void start('refresh') }
    const openOptions = (): void => { if (activity.getSnapshot().active && lifecycle.current && (!task || task.current())) void runtime.openOptions() }
    const stop = (): void => {
        if (!activity.getSnapshot().active || !taskCurrent()) return
        frame.focusHandle()
        if (preparingRef.current && !preparation.current?.sent) {
            preparation.current = undefined
            attempt.current = undefined
            preparingRef.current = false
            setPreparing(false)
            restore({ status: 'cancelled', text: '', outputRenderingFormat: 'inherit' })
        } else cancel()
    }
    const requestLocked = (): boolean => !activity.getSnapshot().active || !taskCurrent() || preparingRef.current || transferringRef.current || replacingRef.current || composingRef.current
    const chooseTarget = (language: string): void => {
        if (requestLocked() || !autoTargets) return
        clearCandidate()
        if (task?.chooseTarget(language, autoTargets)) frame.focusHandle()
    }
    const chooseAction = (choice: string): void => {
        if (requestLocked()) return
        clearCandidate()
        if (task) { if (task.chooseAction(choice)) frame.focusHandle(); return }
        attempt.current = undefined
        inlineSpeech.retire()
        cancel()
        reader.stop()
        setActionId(choice)
    }
    const disabled = !active || preparing || transferring || replacing || composing
    const lookupBusy = disabled || busy
    const copyButton = (target: CopyTarget) => {
        const copied = copyStatus === 'copied' && copyFeedback?.operation.target === target
        const title = quick.t(target === 'original' ? 'card.copyOriginal' : target === 'term' ? 'lookup.copy' : 'card.copyTranslation')
        const label = target === 'translation' ? common.t(copied ? 'action.copied' : 'action.copy')
            : copied ? quick.t(target === 'term' ? 'lookup.copied' : 'card.originalCopied') : title
        return <button type="button" className="ai-btn ai-btn--icon" aria-label={label} title={title} disabled={!active} onClick={() => void copy(target)}>{copied ? <CheckIcon /> : <CopyIcon />}</button>
    }
    const originalTools = <div className="ai-card__actions ai-card__original-tools">
        {copyButton('original')}
        {reader.available ? <button type="button" className="ai-btn ai-btn--icon ai-card__speak-source" title={quick.t('card.readOriginal')} aria-label={listenLabel} aria-pressed={speakingSource} disabled={!active || preparing || replacing || transferring} onClick={() => listen('source')}>{speakingSource ? <StopIcon /> : <SpeakerIcon />}</button> : null}
        {contextualLookup ? <button type="button" className="ai-btn ai-card__full-text" title={quick.t('lookup.fullHint')} disabled={lookupBusy} onClick={fullText}>{quick.t('lookup.full')}</button> : null}
    </div>
    const dictionary = state.resolution?.dictionary ?? /^\s*Word(?:: |： ?)/.test(state.text)
    const controls = inlineSpeech.controls ? { ...inlineSpeech.controls, renderIcon: (reading: boolean) => reading ? <StopIcon /> : <SpeakerIcon /> } : undefined
    const language = state.language
    const from = language?.sourceLanguage ?? state.input?.sourceLanguage ?? 'auto'
    const to = language?.targetLanguage ?? state.input?.targetLanguage ?? targetChoice
    const { source: fromName, hint } = cardDirection(from, to ?? 'auto', language?.sourceKind, common)
    // The source renders in the shell's own React tree so a press on it can drag the handle.
    useLayoutEffect(() => {
        if (!pagePreview && to) {
            frame.setDirection({ from: fromName, hint, target: to, kind: language?.sourceKind })
            return () => frame.setDirection(undefined)
        }
    }, [frame, pagePreview, fromName, hint, to, language?.sourceKind])
    const selectedAction = contextualLookup || derivedInput ? 'translate' : actionId ?? state.input?.actionId ?? pageAction?.id ?? 'translate'
    const saved = collect.state.status === 'saved'
    const openMenu = useCallback((open: boolean) => {
        if (open) { clearCandidate(); dismissWords.current?.() }
        setMenuOpen(open)
    }, [clearCandidate])
    const openTargets = useCallback((open: boolean) => {
        if (open) { clearCandidate(); dismissWords.current?.() }
        setTargetOpen(open)
    }, [clearCandidate])
    dismissLayer.current = () => {
        if (!menuOpen && !targetOpen) return !!resultUi.current?.dismiss?.() || !!lookupUi?.dismiss?.()
        setMenuOpen(false)
        setTargetOpen(false)
        ;(menuOpen ? actionButton : targetButton).current?.focus()
        return true
    }
    const targets = task && autoTargets && to && !pagePreview ? <TargetLanguageMenu trigger={targetButton} open={targetOpen} disabled={disabled}
        choice={state.input?.targetLanguage ?? targetChoice ?? to} target={to} pair={autoTargets} onOpen={openTargets} onChoose={chooseTarget} /> : null
    const picker = <QuickActionMenu trigger={actionButton} open={menuOpen} disabled={disabled} actions={actions} selected={selectedAction}
        recorded={task?.mode === 'restore' || !actions.some(item => item.id === selectedAction) ? pageAction : undefined}
        lookup={!!contextualLookup} preview={pagePreview} onOpen={openMenu} onChoose={chooseAction}
        pageCommand={!compact && pageSource ? !lookupBusy && (lookupUi?.preview ?? false) : undefined} />
    const panel = !compact && !pagePreview ? <button type="button" className="ai-btn ai-btn--icon" aria-label={transferring ? quick.t('card.opening') : quick.t('card.openInSidePanel')} disabled={!active || transferring || replacing || !!contextualLookup && preparing} title={quick.t('card.transferTitle')} onClick={() => void transfer()}><PanelIcon /></button> : null
    return (
        <>
            <div className="ai-card__body" data-page-preview={pagePreview ? 'true' : undefined}>
                {frame.action ? createPortal(picker, frame.action) : picker}
                {frame.target ? createPortal(targets, frame.target) : targets}
                {details ? <div className="ai-card__lookup-source" ref={lookupIdentity} tabIndex={-1} role="group" aria-label={quick.t('lookup.source')} hidden={pagePreview}><p className="ai-card__lookup-term">{selection.text}</p>{originalTools}</div> : null}
                {selectedTerm && lookupUi?.termTools ? createPortal(copyButton('term'), lookupUi.termTools) : null}
                {!compact && !details ? <QuickContextualLookupControls originalTools={lookupUi?.sourceTools ? createPortal(originalTools, lookupUi.sourceTools) : originalTools} options={{ mode: 'quick', owner: lookupUiOwner, locale: quick.locale,
                    current: () => activity.getSnapshot().active && !!lifecycle.current && (!task || task.current()) && source.current.selection === selectionSource && source.current.runtime === runtime && source.current.translation === translation,
                    canQuery: () => !lookupBlocked(), focusIdentity: task?.mode === 'new' && !!contextualLookup,
                    onControl: (cancel, handle) => { cancelLookupUi.current = cancel; setLookupUi(handle) },
                    onSuspend: cancel => { suspendLookupUi.current = cancel },
                    automatic: { get: () => display.getSnapshot().rendering.lookupAutomatically, capture: captureLookup },
                    onElements: (_field, identity) => { lookupIdentity.current = identity },
                    view: { text: selection.text, actionButton: () => actionButton.current, currentTerm: selectedTerm,
                        pageContext: pageSource && { prepare: invalidated => {
                            if (lookupBlocked()) return 'changed'
                            const owner = captureLookupOwner()
                            clearCandidate(); retireWords.current?.()
                            const prepared = pageSource.prepare(invalidated)
                            if (typeof prepared === 'string') return prepared
                            return { ...prepared,
                                current: () => { if (!owner()) { prepared.cancel(); return false } return prepared.current() },
                                confirm: () => {
                                    if (!owner()) { prepared.cancel(); return 'changed' }
                                    const data = prepared.confirm()
                                    return typeof data === 'string' ? data : task?.choosePageContext(data) ? data : 'changed'
                                },
                            }
                        } },
                        blocked: lookupBusy, canQuery: active && !!task && task.current(),
                        onPagePreview: open => { if (lifecycle.current && (!task || task.current())) setPagePreview(open) },
                        speechAvailable: reader.available, speaking: speakingLookup,
                        normalizeRange, onComposition: active => { composingRef.current = active; setComposing(active); clearCandidate() },
                        onQuery: range => queryLookup(range), onTranslate: translatePart, onListen: listenLookup,
                    },
                }} /> : null}
                <div className="ai-card__reading" hidden={pagePreview} role="region" aria-label={quick.t('card.reading')} tabIndex={0}>
                    {dictionary ? <span className="ai-card__tag">{common.t('badge.dictionary')}</span> : null}
                    <div className="ai-card__result" aria-live="polite" aria-busy={busy || preparing} ref={wordRoot} tabIndex={0}>
                        {state.text ? <div className="ai-card__text"><ResultViewContent text={state.text} status={state.status} markdown={isMarkdownOutput(state.outputRenderingFormat, rendering.markdown)} renderer={QuickMarkdownView} controls={controls} wordHover={words.enabled && !state.truncated} dictionary={dictionary} targetLanguage={to} truncated={state.truncated} current={() => !!lifecycle.current && (!task || task.current())} /></div>
                            : busy ? <p className="ai-card__muted ai-card__waiting">{common.t('status.waitingForProvider')}</p> : null}
                    </div>
                    <div className="ai-card__feedback">
                        {state.status === 'cancelled' ? <p className="ai-card__muted" role="status">{common.t('status.stopped')}</p> : null}
                        {suspendedRequest ? <p className="ai-card__muted" role="status">{quick.t('card.requestSuspended')}</p> : null}
                        {truncated ? <p className="ai-card__muted" role="status">{quick.t('card.selectionTruncated', { limit: new Intl.NumberFormat(common.locale).format(QUICK_SELECTION_LIMIT) })}</p> : null}
                        {state.truncated ? <p className="ai-card__muted" role="status">{quick.t('card.truncated')}</p> : null}
                        <HistorySaveWarning warning={preparing ? undefined : state.historyWarning} />
                        {state.error ? <CardError error={state.error} t={common} /> : null}
                        <ResultLanguageNotes language={language} className="ai-card__muted" />
                        {settingsChanged ? <p className="ai-card__muted">{quick.t('card.settingsChanged')}</p> : null}
                        {reader.state.status === 'failed' && !reader.state.target?.startsWith('word:') && (!reader.state.target?.startsWith('inline:') || reader.state.target === LOOKUP_SPEECH_TARGET || inlineSpeech.failureReason) ? <p className="ai-card__muted" role="status">{common.t(`speech.${reader.state.reason ?? 'unknown'}`)}</p> : null}
                        {copyStatus === 'unavailable' ? <p className="ai-card__muted" role="status">{quick.t('card.copyUnavailable')}</p> : null}
                        {transferError !== undefined ? <p className="ai-card__error" role="alert">{failureText(transferError, common, quick.t('card.transferFailed'))}</p> : null}
                        {collect.state.error !== undefined ? <p className="ai-card__error" role="alert">{failureText(collect.state.error, common, common.t('collect.failed'))}</p> : null}
                        {replaceError ? <p className="ai-card__error" role="alert">{quick.t(`replace.${replaceError}`)}</p> : null}
                    </div>
                </div>
                <ResultSelectionControls options={task && state.status === 'completed' && wordRoot.current && !pagePreview ? {
                    mode: 'result', owner: resultOwner, locale: quick.locale, current: resultCurrent, canQuery: resultCurrent,
                    onControl: (_cancel, handle) => { resultUi.current = handle },
                    view: { body: wordRoot.current, capture: captureResult, onSelectionStart: () => { cancelLookupUi.current?.(); dismissWords.current?.() } },
                } : undefined} />
                {pagePreview ? null : <PageModelNote model={pageModel} />}
            </div>
            <div className="ai-card__tools" hidden={pagePreview}>
                <div className="ai-card__actions ai-card__primary-actions">
                    {state.text ? <>
                        {copyButton('translation')}
                        {reader.available ? <button type="button" className="ai-btn ai-btn--icon" aria-label={common.t(speakingResult ? 'action.stopReading' : 'action.listen')} title={quick.t('card.readTranslation')} aria-pressed={speakingResult} disabled={!active || busy || preparing || replacing || transferring} onClick={() => listen('result')}>{speakingResult ? <StopIcon /> : <SpeakerIcon />}</button> : null}
                        {!compact && collect.collectable && collect.state.status !== 'unavailable' ? <button type="button" className="ai-btn ai-btn--icon ai-card__collect" aria-label={saved ? common.t('action.saved') : collect.state.status === 'busy' ? common.t('action.saving') : common.t('action.saveWord')} aria-pressed={saved} disabled={!active || preparing || composing || transferring || replacing || collect.state.status === 'unknown' || collect.state.status === 'busy'} title={quick.t('card.saveToVocabulary')} onClick={() => { const current = getState(); if (activity.getSnapshot().active && taskCurrent() && !preparingRef.current && !replacingRef.current && !transferringRef.current && !composingRef.current && current.input === state.input && current.text === state.text && current.status === 'completed' && matchesContextInput(current.input)) void collect.toggle() }}><StarIcon filled={saved} /></button> : null}
                    </> : null}
                    {state.text || busy || preparing || retry || panel ? <span className="ai-card__spacer" /> : null}
                    {panel}
                    {busy || preparing ? <button type="button" className="ai-btn ai-card__stop" disabled={!active} onClick={stop}><StopIcon />{common.t('action.stop')}</button>
                        : state.status === 'completed' ? <button type="button" className="ai-btn ai-btn--icon" title={common.t('action.translateAgain')} aria-label={common.t('action.translateAgain')} disabled={disabled} onClick={rerun}><RefreshIcon /></button>
                            : <CardRecovery t={common} retryDisabled={disabled} optionsDisabled={!active} onRetry={retry ? rerun : undefined} onOptions={state.error?.code === 'CONFIG_INVALID' ? openOptions : undefined} />}
                    {/* Pressing keeps focus and the caret in the page; keyboard activation restores the caret in the Kernel. */}
                    {writable && caret && (state.text || busy || preparing) ? <button type="button" className="ai-btn ai-btn--icon ai-card__write" aria-label={replacing ? quick.t('card.replacing') : quick.t('card.replace')} title={quick.t('card.replace')} disabled={!active || !canReplace || replacing || transferring} onMouseDown={(event) => event.preventDefault()} onClick={() => void replace()}><WriteBackIcon /></button> : null}
                </div>
            </div>
        </>
    )
}
